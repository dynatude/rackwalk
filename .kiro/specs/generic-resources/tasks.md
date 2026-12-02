# Implementation Plan: generic-resources

## Overview

This plan adds the Generic_Extension, the second Extension of Rackwalk, to the existing workspace. hall-model, hall-view, access-and-audit, and administration are built in `@rackwalk/contract`, `@rackwalk/backend`, and `@rackwalk/client`, so no task recreates the Extension_Registry, the fallback-kind classifier, the Production_Adapters, the Simulated_Adapter, the appearance registry, or the bench harness. The tasks create the new package `@rackwalk/extension-generic` (`packages/extension-generic`), make the changes to shared code that the design lists under "Changes to shared code", and wire the module into the backend and the client. Each task that changes an existing module also updates the existing tests that the change affects, so that they pass.

The order follows the design. The contract additions come first, then the new package with its declaration, Health_Rule conditions, and simulation generator. The generic options of the shared backend code follow: the case-insensitive classifier comparison, the Production_Adapter's handling of non-failing incomplete reads, and the refined fault pool. After them come the resource-list reads of `AwsClient` and `AzureClient` and the Provider_Supports in the extension package, tested against the mock SDKs, so no test reaches a real cloud. The module then joins `EXTENSION_MODULES`, and the backend property and integration tests run against it. The client appearances and the bench profile come last.

Out of these tasks (design, "Scope and non-goals"): the Fallback_View presentation of Generic_Equipment and Requirement 7, criterion 4, which wait until fallback-view is built. No task writes code for them. The network-topology spec has no code yet, so `packages/extension-network` does not exist, and no task depends on it. The tasks add the `generic` bench profile and its checks; running the benchmarks is a manual step on Reference_Hardware.

Tasks 11 to 19 implement the storage amendment of 2026-12-02 (Requirements 9 to 12 and the changed Requirements 1, 4, 6, 7, 8, and 10; design.md, "Storage amendment", design choices 17 to 30, and Properties 3 to 19). They run in this order: the contract (`STORAGE_TYPES`, `isStorageType`, `LeftOutCheck`, and the optional `isLeftOut`); the backend's `buildLeftOutCheck` and its use in the classifier, the Production_Adapter, and `generateWorld`; the Generic_Extension's storage kinds, `splitStorage`, readers, Console_Link, and simulation; the client's category mapping and storage appearances; the storage health, partition, and placement tests, the existing-Data_Hall test, and the check that the Compute_Extension and the Network_Extension read no Storage_Type; the updates of the existing Generic tests; and the bench profile. A sub-task that changes behaviour also updates the existing tests that the change breaks, so that the suite passes after each top-level task. Task 17 then extends the existing Generic property and integration tests with the storage cases. The Layout_Mapper, State_Sync, and normalization need no code change (design choice 24), and the wording change of hall-model Requirement 3, criteria 12 and 30 belongs to hall-model (Dependencies, item 11), so no task makes it. The Fallback_View entry of a Storage_Resource (Requirement 12, criterion 7) waits for fallback-view like the rest of the Fallback_View work.

Commands follow `rackwalk-tech.md` and always run once: `npm install`, `npm run build` (`tsc -b`), `npm run typecheck`, `npm test` (`vitest run`), and `npm run lint` (`biome check`). `npm run build` runs before `npm run typecheck` and `npm test`, because both use the build output of `@rackwalk/contract` and `@rackwalk/extension-generic`. No task starts Vitest in watch mode, `tsc --watch`, `node --watch`, or the Vite dev server.

## Tasks

- [x] 1. Add the shared types to the contract
  - [x] 1.1 Add `ProviderResource` and the resource read-client interfaces
    - New `packages/contract/src/provider-resource.ts`: `ProviderResource` (`id`, `providerType`, optional `region`, optional `zones`, optional `name`, `tags`), `AwsResourceReadClient` with `listResources()` giving `{ resources, incompleteRegions: { region, problem }[] }`, and `AzureResourceReadClient` with `listResources()` giving `{ resources, zonesUnavailable }`, with the shapes of the design's Data Models (design choice 3)
    - Doc comments name the Requirement 4 table and criteria 6 and 7; the module imports no SDK
    - Export the module from `packages/contract/src/index.ts`
    - _Requirements: 4.3, 4.5, 4.6, 4.7_
  - [x] 1.2 Let a reader report a non-failing incomplete read
    - `packages/contract/src/extension.ts`: `RawExtensionItems` gains the optional `incompleteReads?: IncompleteRead[]`, documented as a partial list or missing values that do not fail the read (design choice 4)
    - `packages/contract/src/adapter.ts`: `IncompleteRead`'s doc comment states that `region` is absent where the record covers the whole Cloud_Connection, and names Requirement 4, criteria 6 and 7 of generic-resources
    - `packages/contract/src/records.ts`: `IncompleteData`'s doc comment gains criterion 7
    - _Requirements: 4.6, 4.7_
  - [x] 1.3 Move `zoneOrRegion` into the contract
    - Move `zoneOrRegion` unchanged from `packages/backend/src/adapters/production-adapter.ts` to `packages/contract/src/extension.ts`, beside the raw item types, and export it through `index.ts` (design choice 11)
    - `production-adapter.ts`, `adapters/aws/client.ts`, and `adapters/azure/client.ts` import it from `@rackwalk/contract`; update the comments in `aws/compute-provider.ts` and `azure/compute-provider.ts` that name its place
    - Move the `zoneOrRegion` cases of `production-adapter.test.ts` to the contract tests of task 1.4, and change the import of `packages/backend/test/production-zone.property.test.ts` to `@rackwalk/contract`, so that `npm run build` and the existing tests pass
    - _Requirements: 4.3, 4.7_
  - [x] 1.4 Write unit tests for the contract additions
    - `packages/contract/src/extension.test.ts` additions: `zoneOrRegion` gives the provider's zone, and the Region name for `undefined`, `null`, and `""` (the cases moved by task 1.3); a `RawExtensionItems` with `incompleteReads` that hold a record with a Region and one without type-checks and serializes as JSON
    - _Requirements: 4.3, 4.6, 4.7_

- [x] 2. Create the `@rackwalk/extension-generic` package with its declaration and simulation
  - [x] 2.1 Set up the package and its build wiring
    - New `packages/extension-generic/package.json`: `"name": "@rackwalk/extension-generic"`, `"version": "0.0.0"`, `"private": true`, `"type": "module"`, `main`, `types`, `exports`, and `files` as in `@rackwalk/contract`, the scripts `build: "tsc -b"`, `typecheck: "tsc --noEmit -p tsconfig.typecheck.json"`, and `test: "vitest run"`, `dependencies: { "@rackwalk/contract": "*" }`, and the devDependencies `typescript` `^7.0.2`, `vitest` `^4.1.12`, and `fast-check` `^4.11.0` ("Package setup")
    - New `packages/extension-generic/tsconfig.json` (extends `../../tsconfig.base.json`, `rootDir: "src"`, `outDir: "dist"`, `tsBuildInfoFile: "dist/tsconfig.tsbuildinfo"`, `include: ["src"]`, `exclude: ["src/**/*.test.ts"]`, a reference to `../contract`) and `tsconfig.typecheck.json` (`composite: false`, `noEmit: true`, `include: ["src", "test"]`)
    - New `packages/extension-generic/src/index.ts`, the package's export list, which tasks 2.4 and 5.3 fill, so that `npm run build` succeeds from the start
    - Root `tsconfig.json`: a reference to `./packages/extension-generic`; `packages/backend/tsconfig.json`: a reference to `../extension-generic`
    - `packages/backend/package.json` `dependencies`: `"@rackwalk/extension-generic": "*"`, `@aws-sdk/client-resource-explorer-2` `^3.1179.0`, `@azure/arm-resources` `^8.0.0`, and `@azure/arm-resourcegraph` `^5.0.0` (design choices 2 and 9); run `npm install` once, so that `package-lock.json` records them
    - No change to `vitest.config.ts` or `biome.json`
    - _Requirements: 8.3_
  - [x] 2.2 Write the Extension_Declaration and the Health_Rule conditions
    - New `packages/extension-generic/src/declaration.ts`: `GENERIC_EXTENSION_NAME = "Generic"`, `GENERIC_FEATURE = "generic-resources"`, `GENERIC_KINDS` (`Generic_Resource`, `Generic_Equipment`, `Generic_Rack`), the field names `providerType` and `tags`, and the `ExtensionDeclaration` as data, as "The Extension_Declaration" lists it: `enabledByDefault: true`; the entity kind with the `status` Health_Signal and the fields `providerType` (`string`, `forDisplay`, `searchField`) and `tags` (`string-list`, `searchField`); the Equipment_Kind with height 1, `rackKinds: [Generic_Rack]`, `appearanceId: "generic-unit"`, no `rowPlacement`, and `noDataOptOut: true`; the Rack_Kind with `declaredSlotCount: 40`, `position: "last"`, and `overviewAppearanceId: "generic-rack"`; the three default Health_Rules in the order fault, warning, ok; the feature `generic-resources` with the one kind; `fallbackKind: Generic_Resource`; the `simulation` counts and fault of "The simulation definition"; and empty Component_Kind, Link_Kind, Association_Kind, Operation, setting, and Topology_Definition entry lists with no View_Layer
    - New `packages/extension-generic/src/health.ts`: the conditions `statusFault`, `statusWarning`, and `statusOk`, which read the item's own `STATUS_SIGNAL`, as a `Record<string, HealthCondition>`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.1, 3.2, 3.3, 3.4, 3.5, 5.1, 5.4, 5.5, 6.1_
  - [x] 2.3 Implement the simulation generator
    - New `packages/extension-generic/src/simulation.ts`: `PROVIDER_TYPES` (`disk`, `database`, `load balancer`, `storage bucket`, `queue`) and the `SimulationGenerator` whose `generate({ compute, counts, random })` returns `{ fallbackResources }` by the rules of design choice 13: the order by Region and zone, the index restarting in each Data_Hall, `PROVIDER_TYPES[i mod 5]`, the no-status rule `floor((i + 1) × p / 100) > floor(i × p / 100)`, `status: "ok"` otherwise, the `providerId`, name, and fields, and `availabilityZone: "none"` for the resources without a zone
    - The generator never reads `random`, and gives an empty `operationChanges`
    - _Requirements: 6.2, 6.3, 6.4, 6.6_
  - [x] 2.4 Assemble the Extension module
    - `packages/extension-generic/src/index.ts`: export `genericExtension: ExtensionModule` with the declaration of task 2.2, the conditions of `health.ts`, the generator of task 2.3, and `providerSupports: {}`, which task 5.3 fills; export the constants of `declaration.ts` and `PROVIDER_TYPES`
    - _Requirements: 1.1, 6.1, 8.3_
  - [x] 2.5 Write unit tests for the declaration, the conditions, and the generator
    - `packages/extension-generic/src/declaration.test.ts`: the name, `enabledByDefault`, the feature and its kind, the fallback kind, the empty lists and no View_Layer; the Equipment_Kind's height, Rack_Kind, `noDataOptOut`, and default row placement; the Rack_Kind's 40 slots and `last` position; both fields with their labels, value types, and marks; the three Health_Rules in order; the appearance identifiers; the counts with defaults and ranges and the fault values
    - `packages/extension-generic/src/health.test.ts`: each condition on `ok`, `warning`, `fault`, another value, and no `status`
    - `packages/extension-generic/src/simulation.test.ts`: one Region of 4 zones with 4,500 per zone and 2,000 without a zone gives 20,000 Generic_Resources in one Data_Hall
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.1, 3.2, 3.3, 3.4, 3.5, 5.1, 5.4, 5.5, 6.1, 6.6_
  - [x] 2.6 Write property test for the simulation generator
    - `packages/extension-generic/src/simulation.generate.property.test.ts`, over generated counts (0 per zone, 0 without a zone, and 0 and 100 percent included) and `compute` inputs with several Regions, several zones, and Regions without zones; the random source is the stub of the new `packages/extension-generic/test/support/no-draw-random.ts`, which throws on any draw
    - **Property 4: The simulation generates the configured resources**
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.6**

- [x] 3. Change the shared backend code that the Generic_Extension relies on
  - [x] 3.1 Add the case-insensitive provider-id comparison to the classifier
    - `packages/backend/src/adapters/fallback-classifier.ts`: `FallbackClassifierInput` gains `caseInsensitiveProviderIds?: boolean`; where it is true, reported identifiers and listings compare and de-duplicate by `toLowerCase()`, and the result keeps the listing's own identifier; absent keeps the exact comparison (design choice 10)
    - Update the file comment's rules, and keep `fallback-classifier.test.ts` and `fallback-classifier.property.test.ts` passing unchanged
    - _Requirements: 4.2_
  - [x] 3.2 Fold readers' incomplete reads and find fallback sources through a map
    - `packages/backend/src/adapters/production-adapter.ts`: `#runStage` appends each record of a successful reader's `items.incompleteReads` unless a record with the same `kind` and `region` (absent compared as a value of its own) is there; the refused-read path keeps one record per kind (design choice 4)
    - `#assemble` records the first source of each candidate's provider identifier in a `Map` while it collects the candidates and looks up each kept resource there, so the work is linear (design choice 15)
    - `ProductionAdapterInput` gains `providerIdComparison?: "exact" | "case-insensitive"` (default `exact`), passed to `classifyFallbackResources` as `caseInsensitiveProviderIds`; `packages/backend/src/adapters/azure/registration.ts` sets `case-insensitive`, and the AWS registration is unchanged (design choice 10)
    - `readOne` of a fallback resource is unchanged (design choice 14)
    - _Requirements: 4.2, 4.6, 4.7_
  - [x] 3.3 Leave items without their fault's signals out of the Simulated_Adapter's fault pool
    - `packages/backend/src/adapters/simulated/schedule.ts`: `#faultPool` admits an item only where it reports at least one Health_Signal that the `degraded` or `critical` values of its kind's fault type name; the weighting by kind counts the items in the pool (design choice 6)
    - Update `schedule.test.ts` ("sets the declared values, three in ten Critical, spread over the kinds by count" and `faultableCount`) to count only the pooled items; re-run the seed-0 regression case of `fault-recovery.property.test.ts` and re-pin it to a seed and settings that give the migration-off-the-faulted-Host scenario again; confirm that the sampling test pinned to seed 10,009 still sees faults of every fault kind
    - Record the amendment in the code comment of `#faultPool` and in hall-model `design.md`, design choice 12, as the design asks
    - _Requirements: 6.4, 6.5_
  - [x] 3.4 Write unit tests for the classifier option and the Production_Adapter changes
    - `fallback-classifier.test.ts` additions: with `caseInsensitiveProviderIds`, a listing whose identifier differs from a reported VM's only in case is dropped, two listings that differ only in case give one entity with the first listing's identifier, and without the option both stay as today
    - `production-adapter.test.ts` additions, with stub readers: two Regions in a reader's `incompleteReads` give two records; a record without a Region and one with a Region of the same kind both stay; a refused reader's record and a successful reader's records combine as design choice 4 states; `providerIdComparison: "case-insensitive"` drops a fallback listing that matches a reported VM in another casing; a `readOne` of a kept fallback resource re-runs its reader and finds it
    - _Requirements: 4.2, 4.6, 4.7_
  - [x] 3.5 Write unit tests for the refined fault pool
    - `schedule.test.ts` additions with the fixture Extension: a fallback resource without a Health_Signal and an uncabled Fixture_Port are never faulted while faults run, a fallback resource with a Health_Signal is; an item that reports one of two fault signals gets the other added during the fault and loses it at recovery (`applyFault` and `restoreSignals`)
    - _Requirements: 6.4, 6.5_

- [x] 4. Add the resource-list reads to the provider clients
  - [x] 4.1 Add the Resource Explorer reads to `AwsClient`
    - `packages/backend/src/adapters/aws/client.ts`: `AwsSdk.resourceExplorer(region, credentials)` builds a `ResourceExplorer2Client`; its sender type `AwsResourceExplorerReadSender` admits `ListIndexesCommand` and `ListResourcesCommand` only; the client keeps one such client per Region beside its EC2 clients and drops both maps when the credentials change
    - `listResources()` reads by design choice 7: `ListIndexes` in the home Region with `MaxResults: 100`, `regions()`, `ListResources` in the aggregator Region without a `ViewArn`, else or after its refusal in each indexed Region, `MaxResults: 500` through `#pages`, the incomplete Regions (no index of their own, or refused in step 4) sorted, each with its problem text, and the mapping to `ProviderResource` with the `tags` property
    - `AwsRequestError` gains `service: "EC2" | "Resource Explorer"`, named in its message and every problem text; `classifyRequestError` classifies refused reads per service (`UnauthorizedOperation` for EC2; `AccessDeniedException` and `UnauthorizedException` for Resource Explorer) and keeps the authentication and rate-limit codes for both (design choice 8); problem texts hold no SDK message
    - `class AwsClient implements ProviderClient, AwsResourceReadClient`
    - `packages/backend/test/support/mock-aws-client.ts`: a fake Resource Explorer client that serves indexes and resources per Region, pages on `NextToken`, records each request's `MaxResults`, and refuses chosen requests with `AccessDeniedException` or `UnauthorizedException`; by default it serves an index in every served Region and lists the served instances under `ec2:instance`, so existing tests see no change
    - _Requirements: 4.1, 4.3, 4.5, 4.6_
  - [x] 4.2 Add the Resource Manager and Resource Graph reads to `AzureClient`
    - `packages/backend/src/adapters/azure/client.ts`: `AzureApis` gains `resources` and `resourceGraph`; `createAzureSdkApis` builds a `ResourceManagementClient` and a `ResourceGraphClient` with the compute client's credential and endpoint options
    - `listResources()` reads by design choice 9: `resources.list()` through `nextLink`, then the Resource Graph query `resources | where isnotnull(zones) and array_length(zones) > 0 | project id, zones` for the subscription, 1,000 rows per page with the skip token, keyed by lower-cased id; it maps each `GenericResourceExpanded` with `id` and `type` to a `ProviderResource` and skips the others
    - A Resource Graph error that `classifyAzureError` classifies as a refused read gives every resource without zones and `zonesUnavailable: true`; any other Resource Graph error rejects; a refused Resource Manager list rejects before Resource Graph is asked
    - `class AzureClient implements ProviderClient, AzureResourceReadClient`
    - `packages/backend/test/support/mock-azure-client.ts`: fake `resources.list` and `resourceGraph.resources`; by default the list holds the served virtual machines under `Microsoft.Compute/virtualMachines` with the resource group segment in another casing, and Resource Graph answers with no rows; a test can make Resource Graph refuse or fail
    - _Requirements: 4.1, 4.3, 4.5, 4.7_
  - [x] 4.3 Write unit tests for the AWS resource reads
    - `packages/backend/src/adapters/aws/client.test.ts` additions with the mock SDK: aggregator mode; per-Region mode without an aggregator; a refused aggregator Region falls back to per-Region reads; one Region refused with `UnauthorizedException` while the others are read; Regions without an index reported incomplete and Regions with a local index not; `MaxResults: 500` on every `ListResources` request and paging until no `NextToken`; tags read from the `tags` property; a refused `ListIndexes` rejects as a refused read
    - `classifyReadError` cases: `AccessDeniedException` and `UnauthorizedException` from Resource Explorer are refused reads, the same codes from EC2 are provider errors, `UnauthorizedOperation` from EC2 stays refused, `ThrottlingException` is a rate-limit response for both services, and problem texts name the service and never hold `AWS_MOCK_SECRET`
    - _Requirements: 4.1, 4.3, 4.6_
  - [x] 4.4 Write unit tests for the Azure resource reads
    - `packages/backend/src/adapters/azure/client.test.ts` additions with fake APIs: zones come from the Resource Graph map by lower-cased id with `zonesUnavailable: false`; a Resource Graph `AuthorizationFailed` gives every resource without zones and `zonesUnavailable: true` and does not reject; a Resource Graph 401 or 429 rejects as an authentication error or a rate-limit response; a Resource Manager `AuthorizationFailed` is a refused read and no Resource Graph query is made; an entry without `id` or `type` is skipped
    - _Requirements: 4.1, 4.3, 4.7_

- [x] 5. Implement the Provider_Supports in the extension package
  - [x] 5.1 Implement the AWS Provider_Support
    - New `packages/extension-generic/src/provider/aws.ts`: a `ProviderSupport<AwsResourceReadClient>` with one `ProviderKindReader` (`kinds: [Generic_Resource]`) that calls `listResources()` and maps each record by "The Provider_Supports": identifier, `providerType` at the top level and as a field, the non-empty `Name` tag or the ARN's last part after its final `/` or `:` (the whole ARN where that part is empty), tags as sorted `name=value` entries, the Region or `global`, `availabilityZone: "none"`, and no Health_Signal
    - Each `incompleteRegions` entry becomes one `IncompleteRead { kind: Generic_Resource, region, problem }` in `incompleteReads`
    - _Requirements: 4.2, 4.3, 4.4, 4.5, 4.6_
  - [x] 5.2 Implement the Azure Provider_Support
    - New `packages/extension-generic/src/provider/azure.ts`: a `ProviderSupport<AzureResourceReadClient>` with one reader that maps each record by "The Provider_Supports": the resource name or the id's last segment, the zone where the record has exactly one and `zonesUnavailable` is false, otherwise `zoneOrRegion(region, undefined)` from `@rackwalk/contract`, the Region or `global`, tags as sorted `name=value` entries, and no Health_Signal
    - Where `zonesUnavailable` is true, the reader reports one `IncompleteRead { kind: Generic_Resource, problem }` without a Region, with the Resource Graph text of "The Provider_Supports", and none otherwise
    - _Requirements: 4.2, 4.3, 4.4, 4.5, 4.7_
  - [x] 5.3 Add the Provider_Supports to the module
    - `packages/extension-generic/src/index.ts`: `providerSupports: { aws, azure }`; each covers `generic-resources` through its reader's kind (`coversFeature`)
    - _Requirements: 4.1, 4.5_
  - [x] 5.4 Write property test for the provider mapping
    - `packages/extension-generic/test/provider-mapping.property.test.ts`, with the `ProviderResource` arbitraries of the new `packages/extension-generic/test/support/provider-resources.ts`: AWS-shaped records (ARNs, no zones, a `Name` tag present, empty, or absent, Regions absent, empty, `global`, or named) and Azure-shaped records (resource ids, zero, one, or several zones, a name present or absent), generated `incompleteRegions`, and a generated `zonesUnavailable`, through a fake client
    - **Property 3: The provider mapping follows the Requirement 4 table**
    - **Validates: Requirements 4.3, 4.4, 4.7**

- [x] 6. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 7. Add the Generic_Extension to the backend and test it there
  - [x] 7.1 Register the module in `EXTENSION_MODULES`
    - `packages/backend/src/extensions/modules.ts`: `EXTENSION_MODULES = [computeExtension, genericExtension]`, with `genericExtension` from `@rackwalk/extension-generic`, and the file comment updated
    - Update the tests that assert an exact AWS, Azure, or Simulated_Adapter Capability_Set under `EXTENSION_MODULES` to include `generic-resources`, and the tests that assert exact entity, Equipment, Rack, Row, or Data_Hall counts under the default modules with a simulated Cloud_Connection (`src/example.smoke.test.ts` among them) for the default 20 Generic_Resources per Availability_Zone and 10 per Data_Hall; run the whole suite once to find them
    - A test that passes `EXTENSION_MODULES` together with the fixture Extension would abort startup on two fallback kinds; such a test passes its own module list
    - _Requirements: 1.2, 4.1, 4.5, 8.3_
  - [x] 7.2 Write unit tests for the registered module
    - New `packages/backend/test/generic-extension.registry.test.ts`: the registry loads the default modules without a fault; the Generic_Extension is enabled without a setting and disabled by `enabled: false`; the Generic_Slots_Per_Rack is 40 by default and follows `rackKindSlots.Generic_Rack`; an out-of-range Generic count aborts startup naming the Extension, the count, and the range; the AWS and Azure Capability_Sets include `generic-resources` and, with the Generic_Extension disabled, do not
    - _Requirements: 1.2, 1.3, 2.3, 4.1, 4.5, 6.1_
  - [x] 7.3 Write property test for Generic_Resource health
    - `packages/backend/test/generic-extension.health.property.test.ts`: the backend Health_Aggregator with a registry of the Compute and Generic modules, over generated Generic_Resources with `ok`, `warning`, `fault`, another value, or no `status`
    - **Property 1: Generic_Resource health is total over the status**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.6**
  - [x] 7.4 Write property test for Racks with Generic_Resources without a status
    - `packages/backend/test/generic-extension.rack-health.property.test.ts`: `mapLayout` and `computeHealth` over Inventories that mix Generic_Resources with and without a status
    - **Property 2: A Generic_Resource without a status does not count toward its Rack**
    - **Validates: Requirements 3.5**
  - [x] 7.5 Write property test for the simulated Generic_Resources' health
    - `packages/backend/test/generic-extension.simulated-health.property.test.ts`: `generateWorld` with the Compute and Generic modules, normalization, and the Health_Aggregator, over Simulated_Adapter settings in the style of `test/support/arb/sim-settings.ts` with a Fault_Rate of 0 and `percentWithoutStatus` of 0, and over seeds
    - **Property 5: Generated resources are Healthy without faults or missing statuses**
    - **Validates: Requirements 6.7**
  - [x] 7.6 Write property test for disabling the Generic_Extension
    - `packages/backend/test/generic-extension.disable.property.test.ts`: the setup of hall-model's Property 33 (`src/layout/map-layout.conservative.property.test.ts`) for the Generic_Extension, reusing the inventory, layout-definition, and previous-layout arbitraries of `test/support/arb/`, and checking that no normalized Inventory holds a Generic_Resource while the Generic_Extension is disabled
    - **Property 6: Disabling the Generic_Extension removes exactly its resources**
    - **Validates: Requirements 8.1, 8.2**
  - [x] 7.7 Write integration tests for the AWS and Azure resource reads
    - New `packages/backend/test/generic-resources-read.integration.test.ts`: a Production_Adapter read through each registration with the mock SDKs, whose lists hold resources that overlap reported VMs (on Azure in another casing) and resources of an excluded type; the overlapping and excluded resources are dropped, the rest become Generic_Resources with the mapped fields, a resource without a Region lands in the Region `global`, an AWS Region without an index gives an `incomplete-data` record that names the Cloud_Connection and the Region, and Azure with an answering Resource Graph gives none
    - New `packages/backend/test/generic-resources-azure-zones.integration.test.ts`: the Inventory_Service with the Azure registration and a refusing fake Resource Graph keeps every listed resource, zonal ones included, in the Availability_Zone named after its Region, records one `incomplete-data` problem of kind Generic_Resource without a Region, and does not mark the Cloud_Connection Unavailable; a second full read with Resource Graph answering moves the zonal resources to their zones and leaves no such problem
    - _Requirements: 4.2, 4.3, 4.4, 4.6, 4.7_
  - [x] 7.8 Write integration tests for the simulated faults
    - New `packages/backend/test/generic-resources-simulated-faults.integration.test.ts`: the Simulated_Adapter with the Generic_Extension enabled, `percentWithoutStatus` 50, and a Fault_Rate; faulted Generic_Resources report `status: warning` or `fault` and are Degraded or Critical; Generic_Resources without a status are never faulted and stay Unknown and uncounted; a fault recovers to the prior Health_Signals
    - _Requirements: 6.4, 6.5_
  - [x] 7.9 Write the end-to-end integration test on the Simulated_Adapter
    - New `packages/backend/test/generic-resources.end-to-end.integration.test.ts`: the backend with the default modules and a simulated Cloud_Connection; Generic_Equipment lands in Generic_Racks that stand last in their Row; resources without a zone land in a Row without an Availability_Zone; a Region that holds only Generic_Resources gets a Data_Hall; the Front_Panel details carry `providerType` as a display field; a search for `simulated=true` finds a Generic_Resource
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 4.4, 5.4, 5.5, 6.2, 6.3_

- [x] 8. Implement the generic appearances in the client
  - [x] 8.1 Add field labels and the `dot-grid-band` marker to the appearance registry
    - `packages/client/src/render-model/appearances.ts`: `FaceLabel` gains `field?`, `maxLength?` (default 24), and `keep?` (`"start" | "end"`, default `start`); `MarkerPattern` gains `dot-grid-band` (design choice 12)
    - `packages/client/src/render-model/equipment-instances.ts`: `equipmentInstance` resolves a field label per item (a string as it is, a number or boolean through `String`, a list joined with ", ", `text` where the value is absent or empty), cuts a value longer than `maxLength` code points to `maxLength - 3` with `...` on the side that `keep` drops, and draws a label of more than 16 code points at an em of `16 / length` times the label height; `rebuildEquipmentInstances` reads the new value after a change of the entity
    - Cover the new `MarkerPattern` member wherever a switch over it must be exhaustive, so that `npm run build` and the existing client tests pass
    - _Requirements: 5.2_
  - [x] 8.2 Implement and register the Generic client part
    - New `packages/client/src/extensions/generic/appearances.ts`: `GENERIC_CLIENT_PART` for the Extension "Generic", with constants restating `generic-unit`, `generic-rack`, and `providerType`; the `generic-unit` appearance (face style `generic`, the marker `{ pattern: "dot-grid-band", weight: "regular", text: "RES" }` on both faces, the label `{ text: "Resource", field: "providerType", keep: "end" }` on the front) and the `generic-rack` Overview_Map look (outline `dashed`, pattern `dots`)
    - New `packages/client/src/extensions/generic/three-appearances.ts`: `GENERIC_THREE_PART` with the `generic` face material (a flat plate with a thin inner border 4 mm inside the edge) and the `dot-grid-band` marker material
    - `packages/client/src/app/bootstrap.ts`: `buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART])`; `packages/client/src/app/bootstrap-three.ts`: `threeParts: [COMPUTE_THREE_PART, GENERIC_THREE_PART]`; update `bootstrap.test.ts` where it lists the parts
    - `@rackwalk/client` takes no new workspace dependency
    - _Requirements: 5.1, 5.2, 5.3_
  - [x] 8.3 Write unit tests for the field labels
    - `packages/client/src/render-model/equipment-instances.test.ts` additions: a `field` label with a string, a number, a list, and an absent or empty value (falls back to `text`); a value longer than `maxLength` with `keep: "start"` and `keep: "end"`; the em height above 16 code points; a character outside `ATLAS_CHARSET` drawn as `FALLBACK_GLYPH`; a rebuild after the field value changes
    - A case that lays out a 24-code-point label with the label constants and checks that it fits between the marker text and the right edge of a `RACK_WIDTH` face; where it does not, adjust the two constants of design choice 12
    - _Requirements: 5.2_
  - [x] 8.4 Write unit tests for the Generic client part
    - New `packages/client/src/extensions/generic/appearances.test.ts`: `GENERIC_CLIENT_PART` registers with `COMPUTE_CLIENT_PART` without conflicts; the `generic-rack` look differs from Host_Rack, VM_Rack, and the plain cell; the `generic-unit` marker shape and text differ from the VM_Marker on front and rear; the label resolves to the provider type
    - New `packages/client/src/extensions/generic/three-appearances.test.ts`: the `generic` face style and the `dot-grid-band` pattern resolve to materials
    - _Requirements: 5.1, 5.2, 5.3_

- [x] 9. Add the generic profile to the bench harness
  - [x] 9.1 Add `ScaleHallProfile` to the scale hall and the benchmarks
    - `packages/backend/bench/support/scale-hall.ts`: `ScaleHallProfile` (`fixture`, the default and unchanged, or `generic`) taken by `scaleHallConfig`, `createScaleHall`, and `startScaleHall`; the profile gives the module list, the `extensions` section, the Simulated_Adapter counts, the expected counts, and the change mix of a round (design choice 16)
    - The `generic` profile: modules `[computeExtension, genericExtension]`; one Region of 4 zones with 500 Hosts and 5,000 VMs per zone, Migration_Rate and Fault_Rate 0, and the Generic counts 4,500 per zone, 2,000 without a zone, and 0 percent without a status; expected 2,000 Hosts, 20,000 VMs, 20,000 Generic_Resources, and at least 502 Generic_Racks; a round of 500 VMs to `status: fault` and 500 Generic_Resources to `status: warning` with strides of 40
    - `packages/backend/bench/hall-data.perf.ts` and `packages/backend/bench/client/benchmark-walk.walk.ts` read the profile from `RACKWALK_BENCH_PROFILE`, check the profile's counts in the served state before they measure, and report the Generic_Rack count; the bounds stay those of hall-model Requirement 7, criteria 1 to 3 and hall-view Requirement 8, criteria 1 to 3
    - _Requirements: 7.1, 7.2, 7.3_
  - [x] 9.2 Write unit tests for the bench profiles
    - New `packages/backend/test/scale-hall-profile.test.ts`: `scaleHallConfig` with the `generic` profile enables exactly the Compute_Extension and the Generic_Extension with the counts above, and the `fixture` profile gives the configuration that the benchmarks used before
    - _Requirements: 7.1, 7.2, 7.3_

- [x] 10. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 11. Add the storage types and the Left_Out_Check type to the contract
  - [x] 11.1 Add the list of Storage_Types
    - New `packages/contract/src/storage-types.ts`: `STORAGE_TYPES` as a `readonly` tuple (`as const`) of the nine types of Requirement 10, criterion 1, in the order of design choice 17, and `isStorageType(providerType, storageTypes = STORAGE_TYPES)`, which compares the `toLowerCase()` forms of the type and of each entry, the same comparison as `typeKey` in the client's `resource-categories.ts`, and builds the lower-cased `Set` of the default list once
    - The list is no field of `ExtensionDeclaration`; the doc comments name Requirement 10, criteria 1 and 3, and say that production code uses the default list and the parameter exists for properties
    - Export both from `packages/contract/src/index.ts`
    - _Requirements: 10.1, 10.3, 10.6_
  - [x] 11.2 Add `LeftOutCheck` and the optional `isLeftOut`
    - `packages/contract/src/extension.ts`: `type LeftOutCheck = (providerType: string) => boolean`, documented as the exact, case-sensitive check of generic-resources Requirement 10, criterion 11; `ProviderReadContext<Client>` and `SimulationInput` each gain `isLeftOut?: LeftOutCheck`, where absent means that nothing is left out (design choice 19)
    - The field is optional, so the existing call sites that build a context or an input by hand compile unchanged; export `LeftOutCheck` through `index.ts`
    - _Requirements: 10.10, 10.11_
  - [x] 11.3 Write unit tests for the Storage_Types
    - New `packages/contract/src/storage-types.test.ts`: `STORAGE_TYPES` equals the nine types of Requirement 10, criterion 1; `isStorageType` is true for each entry in its own, upper, and lower case and for `EC2:Volume`, false for `ec2:snapshot`, `Microsoft.Compute/snapshots`, `database`, and the empty string; with a given list it uses that list, and with the empty list it is false for every type
    - _Requirements: 10.1, 10.3_

- [x] 12. Build the Left_Out_Check in the backend and give it to every reader and generator
  - [x] 12.1 Add `buildLeftOutCheck` and use it in the classifier
    - New `packages/backend/src/adapters/left-out-check.ts`: `buildLeftOutCheck(excludedResourceTypes)` returns a `LeftOutCheck` over a `Set` of the list, exact with regard to letter case, with no trimming and no patterns (design choice 19)
    - `packages/backend/src/adapters/fallback-classifier.ts`: replace its own `new Set(input.excludedResourceTypes)` with `buildLeftOutCheck(input.excludedResourceTypes)`; the input keeps the field `excludedResourceTypes`, so no caller changes; the header comment names the shared builder
    - Keep `fallback-classifier.test.ts` and `fallback-classifier.property.test.ts` passing unchanged
    - _Requirements: 10.11, 10.12_
  - [x] 12.2 Pass the Left_Out_Check to the readers of the Production_Adapter
    - `packages/backend/src/adapters/production-adapter.ts`: `retrieveInventory` and `readOne` each build `buildLeftOutCheck(this.#connection.excludedResourceTypes)` once per read and pass it to `#runReader`, which sets `isLeftOut` in the `ProviderReadContext` of every reader that it runs, in both stages of the full read and in the read on request (design choice 20)
    - Every reader receives the check; no code names the Generic_Extension
    - _Requirements: 8.3, 10.4, 10.10_
  - [x] 12.3 Pass the Left_Out_Check to the simulation generators
    - `packages/backend/src/adapters/simulated/generate.ts`: `generateWorld` builds `buildLeftOutCheck(context.excludedResourceTypes)` once and passes it as `isLeftOut` to every generator in step 3; step 4 keeps calling the classifier with the same list (design choice 20)
    - _Requirements: 10.10_
  - [x] 12.4 Write property test for the Left_Out_Check
    - New `packages/backend/src/adapters/left-out-check.property.test.ts`: `buildLeftOutCheck` against `classifyFallbackResources` over generated lists and provider types, with entries changed in letter case and padded with white space, no reported identifier, and one resource of the type
    - **Property 11: The Left_Out_Check agrees with the fallback-kind classifier**
    - **Validates: Requirements 10.11, 10.12**
  - [x] 12.5 Write unit tests for the Left_Out_Check wiring
    - `packages/backend/src/adapters/production-adapter.test.ts` additions: a recording reader receives an `isLeftOut` that marks exactly the Cloud_Connection's listed types, in the full read (both stages) and in `readOne`
    - `packages/backend/src/adapters/simulated/generate.test.ts` additions: a recording generator receives the same check in `generateWorld`
    - New `packages/backend/src/adapters/left-out-check.test.ts`: `EC2:Volume` is left out only by the entry `EC2:Volume`, an entry with surrounding white space matches nothing else, and the empty list leaves out nothing
    - _Requirements: 10.4, 10.10, 10.11_

- [x] 13. Add the storage kinds to the Generic_Extension
  - [x] 13.1 Declare the storage kinds
    - `packages/extension-generic/src/declaration.ts`: `GENERIC_KINDS` gains `storageResource: "Storage_Resource"`, `storageEquipment: "Storage_Equipment"`, and `storageRack: "Storage_Rack"`; the declaration gains the entity kind `Storage_Resource` with the same `FIELDS` and the `status` Health_Signal, the Equipment_Kind `Storage_Equipment` (`entityKind: Storage_Resource`, `height: 1`, `rackKinds: [Storage_Rack]`, `appearanceId: "generic-storage-unit"`, no `rowPlacement`, `noDataOptOut: true`), and the Rack_Kind `Storage_Rack` (`declaredSlotCount: 40`, `equipmentKinds: [Storage_Equipment]`, `position: "last"`, `overviewAppearanceId: "generic-storage-rack"`) (design choice 21)
    - Add `Storage_Resource` to the `kinds` of the three existing default Health_Rules, whose ids, conditions, and results stay, and to the `kinds` of the feature `generic-resources`; add a second `simulation.faults` entry for `Storage_Resource` with `degraded: { status: "warning" }` and `critical: { status: "fault" }`; `fallbackKind` stays `Generic_Resource` and `settings` stays empty
    - Set the `kinds` of the generic reader in `src/provider/aws.ts` and `src/provider/azure.ts` to `[Generic_Resource, Storage_Resource]` in the same step, because `coversFeature` requires a reader to report every kind of the feature, and the AWS and Azure Capability_Sets would otherwise lose `generic-resources` (design choice 22)
    - Update the assertions of `src/declaration.test.ts` that list the feature's kinds, the rules' kinds, the faults, or the kind counts, so that they pass; task 13.6 adds the storage assertions
    - _Requirements: 1.5, 1.6, 4.5, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 11.1, 11.2, 11.3, 11.5, 12.1_
  - [x] 13.2 Implement `splitStorage`
    - New `packages/extension-generic/src/storage.ts`: `StorageSplitOptions` (`storageTypes?`, default `STORAGE_TYPES`; `isLeftOut?`, default nothing left out) and `splitStorage(resources, options)` by the rules of design choice 18: a listing of no Storage_Type goes unchanged into `fallbackResources`; a listing of a Storage_Type that `isLeftOut` marks gives nothing, and its identifier gives no Storage_Resource from any other listing; any other listing of a Storage_Type gives one `RawEntity` of kind `Storage_Resource` with the listing's `providerId`, `name`, `region`, `availabilityZone`, `healthSignals`, and `fields`; the first listing of an identifier is kept, identifiers compare exactly, and the entities are ordered by provider identifier in UTF-16 code unit order
    - Export `splitStorage` and `StorageSplitOptions` from `src/index.ts`
    - _Requirements: 4.8, 6.8, 10.2, 10.3, 10.4, 10.7_
  - [x] 13.3 Split the provider listings in the AWS and Azure readers
    - `packages/extension-generic/src/provider/aws.ts` and `azure.ts`: each reader maps its records as today and returns `splitStorage(mapped, { isLeftOut })` with the `isLeftOut` of its context, beside its `incompleteReads`, as the sketch under "The storage kinds" shows; the reader still calls `listResources()` once and makes no other request (design choices 18 and 22)
    - The AWS reader appends to each Region's problem text the clause that the Generic_Resources and the Storage_Resources of the Region may be incomplete; the record keeps the kind `Generic_Resource` (design choice 23)
    - `AZURE_ZONES_UNAVAILABLE_PROBLEM` takes the text of "The Provider_Supports", which names both kinds; the record keeps its kind and its absent Region (design choice 23)
    - Run the whole suite once and update the existing tests that the split breaks, such as the backend tests whose mock lists hold a type that is now a Storage_Type; Property 3 is updated in task 13.7
    - _Requirements: 4.2, 4.5, 4.8, 4.9, 4.10, 4.11, 4.12, 10.2, 10.4_
  - [x] 13.4 Build the Console_Link for Storage_Resources
    - `packages/extension-generic/src/provider/azure.ts`: `azureGenericConsoleLink` accepts `target.kind` `Generic_Resource` or `Storage_Resource` and builds the same portal address for both, and undefined for every other kind; the file comment names Requirement 4, criterion 13 (design choice 22)
    - Update the case of `src/provider/azure.test.ts` that expects no link for other kinds where it uses `Storage_Resource`
    - _Requirements: 4.13_
  - [x] 13.5 Split the simulated resources
    - `packages/extension-generic/src/simulation.ts`: export `generateGenericItems(input, storageTypes = STORAGE_TYPES)`, which builds the resources of design choice 13 unchanged and returns `splitStorage(resources, { storageTypes, isLeftOut: input.isLeftOut })`; `GENERIC_SIMULATION.generate` calls it with the default list, so `disk` and `storage bucket` resources become Storage_Resources with their identifiers, names, fields, and statuses unchanged, and the count names stay (design choice 25)
    - Export `generateGenericItems` from `src/index.ts`
    - Update `src/simulation.test.ts` to read both outputs; the example of Requirement 6, criterion 6 gives 12,000 Generic_Resources and 8,000 Storage_Resources in one Data_Hall
    - Run the whole suite once and update the backend tests that assert Generic_Resource, Generic_Equipment, Generic_Rack, Rack, or Row counts under the default modules with a simulated Cloud_Connection (`src/example.smoke.test.ts` among the candidates) for 8 Storage_Resources and 12 Generic_Resources per Availability_Zone and 4 and 6 without a zone; re-check the seed-pinned tests that load the Generic_Extension and fault a Generic_Resource, since the Storage_Resource fault entry moves fault slots, and re-pin them where needed
    - _Requirements: 6.2, 6.3, 6.4, 6.6, 6.8, 9.7, 10.4_
  - [x] 13.6 Write unit tests for the storage kinds, the split, and the readers
    - `packages/extension-generic/src/declaration.test.ts` additions: the entity kind with its fields, display and search marks, and Health_Signal; Storage_Equipment with height 1, the only Rack_Kind Storage_Rack, `generic-storage-unit`, no row placement, and the opt-out; Storage_Rack with 40 Rack_Slots, `last`, and `generic-storage-rack`; both kinds in the three Health_Rules and in `generic-resources`, and no other feature; the second fault; `fallbackKind` still Generic_Resource and `settings` still empty
    - New `packages/extension-generic/src/storage.test.ts`: a repeated storage listing gives one entity, the first; a left-out storage listing gives none, also where its identifier is listed again under a type that is not left out; a non-storage listing passes unchanged; `EC2:Volume` is a Storage_Type; the entities are ordered by identifier
    - New `packages/extension-generic/src/provider/aws.test.ts` and `src/provider/azure.test.ts` additions: both kinds in the readers' `kinds`; the AWS record text names both kinds; the Azure zones text names both kinds; a reader with an `isLeftOut` reports no Storage_Resource of a left-out type
    - _Requirements: 1.5, 1.6, 4.11, 4.12, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 10.2, 10.3, 10.4, 11.1, 11.2, 11.3, 11.5, 12.1_
  - [x] 13.7 Update the property test for the provider mapping
    - `packages/extension-generic/test/provider-mapping.property.test.ts` and `test/support/provider-resources.ts`: the record arbitraries include Storage_Types in any letter case; a record of a Storage_Type is expected as a `RawEntity` of kind Storage_Resource and every other record as a `RawFallbackResource`, with the same mapped values either way; the fake client counts one `listResources()` call per read and no other call
    - **Property 3: The provider mapping follows the Requirement 4 table**
    - **Validates: Requirements 4.3, 4.4, 4.7, 4.8, 4.9, 4.10, 4.12**
  - [x] 13.8 Update the property test for the simulation generator
    - `packages/extension-generic/src/simulation.generate.property.test.ts`: count the fallback resources and the Storage_Resource entities together as the generated resources, in the order of design choice 13, and keep the provider-type, status, and no-draw checks
    - **Property 4: The simulation generates the configured resources**
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.6**
  - [x] 13.9 Write property test for the Storage_Resource Console_Link
    - New `packages/extension-generic/src/provider/azure.console-link.property.test.ts`: `azureGenericConsoleLink` over generated ARM-shaped identifiers and Regions, for both kinds and for other kind names
    - **Property 19: A Storage_Resource gets the Console_Link of the same resource as a Generic_Resource**
    - **Validates: Requirements 4.13**

- [x] 14. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 15. Add the storage visuals to the client
  - [x] 15.1 Take the Storage_Types of the category mapping from the contract
    - `packages/client/src/extensions/generic/resource-categories.ts`: `NAMED_TYPES.storage` becomes `[...STORAGE_TYPES, "ec2:snapshot", "backup:backup-vault", "glacier:vaults", "Microsoft.Compute/snapshots", "Microsoft.RecoveryServices/vaults", "Microsoft.DataProtection/backupVaults"]`, with `STORAGE_TYPES` from `@rackwalk/contract`, so the category still holds 15 types; the header comment says that the Storage_Types come from the contract and the other types are restated (design choice 26)
    - `@rackwalk/client` takes no new workspace dependency
    - _Requirements: 10.5, 10.6_
  - [x] 15.2 Add the `stacked-bar-band` marker pattern
    - `packages/client/src/render-model/appearances.ts`: `MarkerPattern` gains `"stacked-bar-band"`; `packages/client/src/overlays/legend-model.ts`: `MARKER_WORDS` gains `"band of stacked bars"`; cover the new member wherever a switch over `MarkerPattern` must be exhaustive, so that `npm run build` and the existing client tests pass (design choice 27)
    - _Requirements: 12.2_
  - [x] 15.3 Add the storage appearances to the Generic client part
    - `packages/client/src/extensions/generic/appearances.ts`: `GENERIC_APPEARANCE_IDS.storageEquipment = "generic-storage-unit"` and `.storageRack = "generic-storage-rack"`; `GENERIC_STORAGE_MARKER` (`stacked-bar-band`, `bold`, `"STO"`, both faces); `GENERIC_STORAGE_UNIT_APPEARANCE` (face style `generic`, Status_LED, the label `{ text: "Storage", field: "providerType", keep: "end", faces: ["front"] }`, the marker, no shape features and no shape variants); `GENERIC_STORAGE_RACK_OVERVIEW` (outline `solid`, pattern `horizontal-lines`, no `rackLook`); `GENERIC_CLIENT_PART` lists both Equipment appearances and both Overview_Map appearances; `DISK_SHELF_TYPES` and the disk-shelf variant stay (design choice 27)
    - `packages/client/src/extensions/generic/three-appearances.ts`: `createStackedBarBandMaterial`, drawn from the coverage of each pixel as the dot grid is, and `GENERIC_THREE_PART.markerPatterns` maps `stacked-bar-band` to it
    - Update `src/extensions/generic/appearances.test.ts` and `src/extensions/network/appearances.test.ts` where they list the registered appearances and Rack_Looks (the storage Rack with the plain tint), so that they pass
    - _Requirements: 12.1, 12.2, 12.3_
  - [x] 15.4 Write property test for the client's storage category
    - `packages/client/src/extensions/generic/resource-categories.property.test.ts` (existing file, one more property): `resourceCategoryOf` over every entry of `STORAGE_TYPES` with generated letter-case variants
    - **Property 17: Every Storage_Type is in the client's storage category**
    - **Validates: Requirements 10.5, 10.6, 10.9**
  - [x] 15.5 Write unit tests for the storage appearances
    - `src/extensions/generic/appearances.test.ts` additions: `GENERIC_CLIENT_PART` registers `generic-storage-unit` and `generic-storage-rack` with the Compute and Network parts without a conflict; the storage marker's pattern and text differ from those of every other registered Equipment appearance, on front and rear; the storage cell's look differs from every other registered Overview_Map look and from `PLAIN_OVERVIEW_LOOK`; the storage Rack resolves to the plain frame tint; the label resolves to the provider type
    - `src/extensions/generic/three-appearances.test.ts` additions: `stacked-bar-band` resolves to a material
    - `src/extensions/generic/resource-categories.test.ts` additions: the storage category holds every entry of `STORAGE_TYPES` and the six snapshot and backup types, 15 in all
    - `src/overlays/legend-model.test.ts` additions: the Legend lists `stacked-bar-band` with its words
    - _Requirements: 10.6, 12.1, 12.2, 12.3_
  - [x] 15.6 Write unit tests for the kind-free storage labels
    - With a displayed state that holds Storage_Resources: `src/overlays/HealthSummary.test.ts`, a Storage Equipment row apart from Generic Equipment; `src/selection/filter.test.ts`, Storage Equipment offered as an Equipment_Kind value and matched by its provider type and tags; `src/render-model/static-hall.labels.test.ts`, the Rack label's second line reads `Storage_Rack` on front and rear and the Overview_Map cell's accessible name reads Storage Rack; `src/panels/tooltip-content.test.ts` and `src/overlays/EntityDetailsPanel.test.ts`, the provider type and tags of a Storage_Resource
    - No code change is expected (design choice 27); where a test fails, fix the kind-free code without naming a kind
    - _Requirements: 12.4, 12.5, 12.6, 12.7_

- [x] 16. Test storage health, the partition, and placement in the backend
  - [x] 16.1 Add the storage test helpers
    - New `packages/backend/test/support/arb/storage.ts`: arbitraries for Inventories that mix Generic_Resources and Storage_Resources with and without a status, for listings with repeated identifiers and Storage_Types in any letter case, for Storage_Type lists and left-out lists drawn partly from the listed types, and for Previous_Layouts built by mapping an Inventory in which a generated subset of the Storage_Resources stand as Generic_Resources; they reuse the arbitraries of `test/support/arb/inventory.ts` and `layout.ts`
    - New `packages/backend/test/support/generic-without-storage.ts`: a variant of the Generic module whose declaration has no Storage_Resource, no Storage_Equipment, and no Storage_Rack, for Property 15
    - _Requirements: 9.8, 10.7, 11.10, 11.11_
  - [x] 16.2 Write property test for Storage_Resource health
    - New `packages/backend/test/generic-extension.storage-health.property.test.ts`: the Health_Aggregator with the Compute and Generic modules, over pairs of a Storage_Resource and a Generic_Resource with the same generated `status` or none
    - **Property 7: Storage_Resource health mirrors Generic_Resource health**
    - **Validates: Requirements 9.4, 9.5, 9.8**
  - [x] 16.3 Write property test for Storage_Racks with Storage_Resources without a status
    - New `packages/backend/test/generic-extension.storage-rack-health.property.test.ts`: `mapLayout` and `computeHealth` over Inventories that mix Storage_Resources with and without a status
    - **Property 8: A Storage_Resource without a status does not count toward its Storage_Rack**
    - **Validates: Requirements 9.6**
  - [x] 16.4 Write property test for the storage partition
    - New `packages/backend/test/storage-partition.property.test.ts`: `splitStorage` from `@rackwalk/extension-generic`, `buildLeftOutCheck`, and `classifyFallbackResources` with the reported identifiers and the split's Storage_Resource identifiers, over the listing arbitraries of task 16.1, with reported identifiers drawn from the non-storage listings
    - **Property 9: Each listed resource is at most one entity, of the kind that its type gives**
    - **Validates: Requirements 4.2, 4.8, 10.2, 10.3, 10.7**
  - [x] 16.5 Write property test for the key of a Storage_Resource
    - New `packages/backend/test/generic-extension.storage-key.property.test.ts`: normalization of the same generated resource once as a fallback resource and once as a Storage_Resource entity, under generated Cloud_Connection identifiers
    - **Property 10: A resource keeps its key when it becomes a Storage_Resource**
    - **Validates: Requirements 10.8**
  - [x] 16.6 Write property test for left-out Storage_Resources across the Cloud_Adapters
    - New `packages/backend/test/generic-extension.left-out.property.test.ts`: the Simulated_Adapter, and the AWS and Azure Production_Adapters through their registrations with the mock SDKs of `test/support/mock-aws-client.ts` and `mock-azure-client.ts`, whose lists hold generated resources of Storage_Types and other types, each over generated left-out lists; the full read and `readOne` of each listed resource, where a left-out storage resource gives `not-found`
    - **Property 12: No Cloud_Adapter reports a Storage_Resource of a left-out type**
    - **Validates: Requirements 10.4, 10.10, 10.13**
  - [x] 16.7 Write property test for the simulated split
    - New `packages/backend/test/generic-extension.simulated-split.property.test.ts`: `generateWorld` with the Compute module and a Generic module whose generator is `generateGenericItems` under a generated Storage_Type list, over generated settings, seeds, and left-out lists, compared with the same world under both lists empty
    - **Property 13: The simulation splits by the list and keeps every other value**
    - **Validates: Requirements 6.8, 6.9**
  - [x] 16.8 Write property test for the Storage_Rack contents
    - New `packages/backend/test/generic-extension.storage-racks.property.test.ts`: `mapLayout` over generated Inventories, Layout_Definitions, and Previous_Layouts, including the Previous_Layouts of task 16.1 that hold former Generic_Equipment
    - **Property 14: Storage Equipment stands only in Storage_Racks**
    - **Validates: Requirements 11.1, 11.2, 11.9**
  - [x] 16.9 Write property test for the Layout without Storage_Resources
    - New `packages/backend/test/generic-extension.no-storage-layout.property.test.ts`: `mapLayout` with the Generic declaration and with the variant of `test/support/generic-without-storage.ts`, over Inventories, Layout_Definitions, and Previous_Layouts without storage items
    - **Property 15: Without Storage_Resources the Layout is the Layout of today**
    - **Validates: Requirements 11.10**
  - [x] 16.10 Write property test for the re-placement of former Generic_Equipment
    - New `packages/backend/test/generic-extension.re-placement.property.test.ts`: a Previous_Layout made by mapping an Inventory in which a generated subset of resources are Generic_Resources, then a mapping of the same Inventory with that subset as Storage_Resources
    - **Property 16: Re-placing former Generic_Equipment moves nothing else**
    - **Validates: Requirements 11.6, 11.7, 11.11**
  - [x] 16.11 Write unit tests for storage placement
    - New `packages/backend/test/generic-extension.storage-placement.test.ts`, with the Compute, Network, and Generic modules: the new Racks of one Row stand in the order Generic_Rack, Network_Rack, Storage_Rack; a Layout_Definition entry that names Generic_Equipment for a Storage_Resource is recorded as unmatched and the entity is placed in a Storage_Rack; `rackKindSlots.Storage_Rack` from the Backend_Configuration and from a Layout_Definition sets the Storage_Rack slot count, 40 applies without either, a value outside 1 to 48 stops startup, and the administration export writes the value; a Storage_Resource without a zone lands in a Row without an Availability_Zone
    - _Requirements: 11.2, 11.4, 11.5, 11.8_
  - [x] 16.12 Write the integration test for storage in an existing Data_Hall
    - New `packages/backend/test/generic-resources-storage-existing-hall.integration.test.ts`: the Inventory_Service with a stored Previous_Layout from before the amendment, in which disks and storage buckets stand as Generic_Equipment; after the first full refresh each of them stands in a Storage_Rack after the last Rack of its Row, every other Equipment item and every Rack keeps its place, a Generic_Rack left without Equipment stays, the emptied Rack_Slots are free, and a search, a selection, and a View_Link by the old key still find each resource
    - _Requirements: 10.8, 11.6, 11.7, 11.11_

- [x] 17. Check the other Extensions' reads and update the existing Generic tests
  - [x] 17.1 Write property test for the Compute and Network reads
    - New `packages/backend/test/support/provider-type-of-id.ts`: `providerTypeOfId`, which gives `<service>:<type>` for an ARN `arn:<partition>:<service>:<region>:<account>:<type>/<id>`, `<namespace>/<type>` of the last `/providers/` part of an Azure resource id with nested types joined by `/`, and none for any other text (design choice 29)
    - New `packages/backend/test/storage-types-not-read.property.test.ts`: `readAwsVms`, `readAzureVms`, and the Network readers of `@rackwalk/extension-network` against recording fake clients whose generated data holds instances, virtual machines, interfaces, and networks and whose resource lists hold resources of every Storage_Type; and the Compute part of `generateWorld` and `NETWORK_SIMULATION.generate` over generated inputs
    - **Property 18: The Compute_Extension and the Network_Extension read nothing of a Storage_Type**
    - **Validates: Requirements 10.14**
  - [x] 17.2 Update the property test for the simulated health
    - `packages/backend/test/generic-extension.simulated-health.property.test.ts`: assert Healthy for every Storage_Resource beside every Generic_Resource, with no configured Health_Rule for either kind
    - **Property 5: Generated resources are Healthy without faults or missing statuses**
    - **Validates: Requirements 6.7**
  - [x] 17.3 Update the property test for disabling the Generic_Extension
    - `packages/backend/test/generic-extension.disable.property.test.ts`: the Inventories hold Storage_Resources and the Previous_Layouts hold Storage_Racks; the disabled Layout lacks the Storage_Equipment and the Storage_Racks beside the Generic ones, with each Row that held only such Racks; no normalized Inventory holds a Storage_Resource
    - **Property 6: Disabling the Generic_Extension removes exactly its resources**
    - **Validates: Requirements 8.1, 8.2**
  - [x] 17.4 Extend the unit tests of the registry, the Production_Adapter, and the fault pool
    - `packages/backend/test/generic-extension.registry.test.ts` additions: the AWS and Azure Capability_Sets still include `generic-resources` with the two-kind reader and lose it with the Generic_Extension disabled; the Storage_Slots_Per_Rack is 40 by default and follows `rackKindSlots.Storage_Rack`
    - `packages/backend/src/adapters/production-adapter.test.ts` additions: a refused generic list gives one `incomplete-data` record for each kind, Generic_Resource and Storage_Resource; a `readOne` of a Storage_Resource re-runs its reader and finds the entity
    - `packages/backend/src/adapters/simulated/schedule.test.ts` additions: a Storage_Resource with a status is faulted to `warning` or `fault`, and one without a status never is
    - _Requirements: 1.6, 4.5, 9.7, 10.4_
  - [x] 17.5 Extend the integration tests of the AWS and Azure reads
    - `packages/backend/test/generic-resources-read.integration.test.ts` additions: lists with Storage_Types give Storage_Resources with the mapped fields and the Region `global` where none is given; a Cloud_Connection that lists `ec2:volume` (AWS mock) or `Microsoft.Compute/disks` (Azure fake) reports neither kind of that type, while `EC2:Volume` stays a Storage_Resource where only `ec2:volume` is listed; an AWS Region without an index gives one record per Region whose text names both kinds
    - `packages/backend/test/generic-resources-azure-zones.integration.test.ts` additions: with Resource Graph refusing, zonal disks stand in the Region-named Availability_Zone and the record names both kinds; with Resource Graph answering, they move to their zones
    - _Requirements: 4.8, 4.9, 4.11, 4.12, 10.3, 10.4, 10.11_
  - [x] 17.6 Extend the integration tests of the simulated faults and the end-to-end flow
    - `packages/backend/test/generic-resources-simulated-faults.integration.test.ts` additions: faulted Storage_Resources report `status: warning` or `fault` and are Degraded or Critical, Storage_Resources without a status stay Unknown and uncounted, and a fault recovers to the prior Health_Signals
    - `packages/backend/test/generic-resources.end-to-end.integration.test.ts` additions: Storage_Equipment lands in Storage_Racks after the Generic_Racks of its Row, a search for `storage bucket` finds Storage_Resources, the Front_Panel details carry `providerType` as a display field, and the Storage_Resources carry Health_States
    - _Requirements: 6.5, 9.3, 9.6, 9.7, 11.4, 11.5_

- [x] 18. Count both kinds in the generic bench profile
  - [x] 18.1 Update the `generic` profile and the benchmarks
    - `packages/backend/bench/support/scale-hall.ts`: the `generic` profile expects 2,000 Hosts, 20,000 VMs, 12,000 Generic_Resources, 8,000 Storage_Resources, at least 302 Generic_Racks, and at least 200 Storage_Racks, checked as lower bounds; a round of 1,000 changes sets 500 VMs to `status: fault`, 250 Generic_Resources and 250 Storage_Resources to `status: warning`, other items each round with strides of 40 (design choices 16 and 30)
    - `packages/backend/bench/hall-data.perf.ts` and `bench/client/benchmark-walk.walk.ts` check and report the Generic_Rack and Storage_Rack counts apart; the bounds stay those of hall-model Requirement 7, criteria 1 to 3 and hall-view Requirement 8, criteria 1 to 3
    - _Requirements: 7.1, 7.2, 7.3_
  - [x] 18.2 Update the unit tests of the bench profiles
    - `packages/backend/test/scale-hall-profile.test.ts`: the `generic` profile's expected counts hold both kinds and their Racks, its round mix holds 500 VMs, 250 Generic_Resources, and 250 Storage_Resources, and the `fixture` profile is unchanged
    - _Requirements: 7.1, 7.2, 7.3_

- [x] 19. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

## Notes

- Every task is required, including every property, unit, and integration test, as in the other Rackwalk task lists. No sub-task carries the optional marker.
- Each property test implements one design property, runs at least 100 fast-check iterations through the shared `vitest.setup.ts`, and is tagged `Feature: generic-resources, Property {number}: {property text}`. Properties 3 and 4 run in `@rackwalk/extension-generic`, because they need no backend. Properties 1, 2, 5, and 6 run in `@rackwalk/backend/test/`, because the extension package cannot depend on the backend that depends on it.
- Test helpers go in each package's `test/support/`: the no-draw random stub and the `ProviderResource` arbitraries in `packages/extension-generic/test/support/`, and the mock SDK changes in `packages/backend/test/support/`. No non-test `src/` file imports `vitest` or `fast-check`; `npm run lint` with `noUndeclaredDependencies` checks this.
- `@rackwalk/extension-generic` depends only on `@rackwalk/contract` at run time and imports no provider SDK. The backend declares the package and the three SDKs of task 2.1, so its `src/` and `bench/` files may import them.
- Task 3.3 changes which item a fault slot draws for a given seed, so it re-pins the affected regression case. It also records the amendment to hall-model design choice 12, as the design requires.
- The Fallback_View presentation of Generic_Equipment and Requirement 7, criterion 4 wait for fallback-view and have no task here. Task 9 builds the `generic` profile; the benchmark runs (`npm run bench` and `npm run bench:client` with `RACKWALK_BENCH_PROFILE=generic`) are manual runs on Reference_Hardware that produce the measurement that decisions item 9 says is still owed.
- Storage amendment (tasks 11 to 19): Properties 3, 4, and 19 run in `@rackwalk/extension-generic`, Property 17 in `@rackwalk/client`, Property 11 next to `left-out-check.ts` in `@rackwalk/backend/src/adapters/`, and Properties 5 to 10, 12 to 16, and 18 in `@rackwalk/backend/test/`, because they cross modules or packages. Each runs at least 100 fast-check iterations and carries the tag above. The new helpers sit in `packages/backend/test/support/` (`arb/storage.ts`, `generic-without-storage.ts`, `provider-type-of-id.ts`).
- Task 18 updates the `generic` profile; the benchmark runs with `RACKWALK_BENCH_PROFILE=generic` stay manual runs on Reference_Hardware, and decisions items 9 and 32 record that the measurement is still owed.
- The Fallback_View entry of a Storage_Resource (Requirement 12, criterion 7) and Requirement 7, criterion 4 wait for fallback-view and have no task here.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "3.1", "3.3"] },
    { "id": 1, "tasks": ["1.3", "2.2", "3.5"] },
    { "id": 2, "tasks": ["1.4", "2.3", "3.2", "4.1", "4.2"] },
    { "id": 3, "tasks": ["2.4", "3.4", "4.3", "4.4", "5.1", "5.2"] },
    { "id": 4, "tasks": ["2.5", "2.6", "5.3", "5.4"] },
    { "id": 5, "tasks": ["6"] },
    { "id": 6, "tasks": ["7.1", "8.1", "9.1"] },
    { "id": 7, "tasks": ["7.2", "7.3", "7.4", "7.5", "7.6", "7.7", "7.8", "7.9", "8.2", "8.3", "9.2"] },
    { "id": 8, "tasks": ["8.4"] },
    { "id": 9, "tasks": ["10"] },
    { "id": 10, "tasks": ["11.1", "11.2"] },
    { "id": 11, "tasks": ["11.3", "12.1"] },
    { "id": 12, "tasks": ["12.2", "12.3", "12.4"] },
    { "id": 13, "tasks": ["12.5"] },
    { "id": 14, "tasks": ["13.1"] },
    { "id": 15, "tasks": ["13.2"] },
    { "id": 16, "tasks": ["13.3"] },
    { "id": 17, "tasks": ["13.4", "13.5"] },
    { "id": 18, "tasks": ["13.6", "13.7", "13.8", "13.9"] },
    { "id": 19, "tasks": ["14"] },
    { "id": 20, "tasks": ["15.1", "15.2", "16.1"] },
    { "id": 21, "tasks": ["15.3", "15.4", "16.2", "16.3", "16.4", "16.5", "16.6", "16.7", "16.8", "16.9", "16.10", "16.11", "16.12"] },
    { "id": 22, "tasks": ["15.5", "15.6", "17.1", "17.2", "17.3", "17.4", "17.5", "17.6"] },
    { "id": 23, "tasks": ["18.1"] },
    { "id": 24, "tasks": ["18.2"] },
    { "id": 25, "tasks": ["19"] }
  ]
}
```
