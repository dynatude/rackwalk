# Design Document: generic-resources

## Overview

The Generic_Extension is the second Extension of Rackwalk. It keeps the product's rule that whatever a cloud account holds is shown in the hall. A resource that is no Host, no VM, and no item of any other enabled Extension becomes a Generic_Resource, drawn as Generic_Equipment in a Generic_Rack of its zone and labelled with the provider's name for its type (Assumption 14; decisions items 1 and 14). Since the storage amendment of 2026-12-02, such a resource whose provider type is a Storage_Type becomes a Storage_Resource instead, drawn as Storage_Equipment in a Storage_Rack (Requirements 9 to 12; decisions items 19 to 34). The section "Storage amendment" below and design choices 17 to 30 cover it.

hall-model already defines most of the extension points that a fallback-kind Extension needs: the fallback kind and its classifier (hall-model Requirement 9, criteria 29 to 31; hall-model design Property 31), the Equipment-without-health-data opt-out (hall-model Requirement 4, criterion 22), the simulation definition with counts and faults, the Provider_Support coverage rule (hall-model Requirement 9, criterion 28), and the Capability_Set feature gate. hall-view draws Extension Equipment and Overview_Map Racks from registered appearances and finds Extension entities through the declared search fields. administration runs the Production_Adapters and carries the incomplete-data records of a read. The Generic_Extension still needs a set of changes to shared code, listed in "Changes to shared code" below. Each of them is a generic option or method that any Extension or provider can use, so the Generic_Extension takes effect only through its declaration, its Provider_Supports, its appearances, and core extension points (Requirement 8, criterion 3).

The design rests on four decisions:

1. **One Extension module, built like the Compute_Extension.** The Generic_Extension is an `ExtensionModule`: a data `ExtensionDeclaration` plus the code the declaration names (the Health_Rule conditions, the simulation generator, and one Provider_Support per Production_Adapter). It lives in a new workspace package `@rackwalk/extension-generic`. The backend lists the module in `EXTENSION_MODULES`, so the registry loads it as it loads the Compute_Extension (design choice 1).
2. **Reads go through the backend's provider clients.** A Provider_Support reader never sees a credential; it receives a pre-built provider client (`ProviderReadContext.client`). The AWS and Azure Provider_Supports read the account's resource list through a new `listResources()` method on the backend's `AwsClient` and `AzureClient`, which already hold the Cloud_Connection's credentials, the SDK wiring, and the error classification (design choices 2, 7 to 9).
3. **Health only where the provider reports it.** Neither AWS nor Azure gives a health status in its resource list, so every Generic_Resource of a real provider is Unknown. The opt-out of Generic_Equipment keeps such a resource out of its Rack's Health_State (Requirement 3, criterion 5; decisions item 6). Only the Simulated_Adapter can turn a Generic_Resource Degraded or Critical in this release.
4. **One label per item, drawn from a field.** The front of each Generic_Equipment item shows the resource's provider type. The appearance registry gains a generic way to draw a field value of the represented entity as a face label (design choice 12).

### Scope and non-goals

In scope now: the Extension_Declaration (Requirements 1 to 3, 5, 6); the AWS and Azure Provider_Supports and the resource-list reads, since administration is built (Requirement 4); the appearances of Generic_Equipment and of the Generic_Rack Overview_Map cell (Requirement 5); the simulation definition (Requirement 6); the response-time, State_Sync, and Hall_View budgets at the generic scale with the Compute_Extension and the Generic_Extension as the only enabled Extensions, measured with the existing bench harness (Requirement 7, criteria 1 to 3; decisions item 17); and the pluggability checks (Requirement 8). The storage amendment is in scope as well: the Storage_Resource kind and its health (Requirement 9), the list of Storage_Types and the Left_Out_Check (Requirement 10), the Storage_Rack and the placement of Storage_Equipment, also in existing Data_Halls (Requirement 11), and the plain storage visuals (Requirement 12). The property, invariant, and model-based criteria of Requirements 3, 6, 8, 9, 10, and 11 become fast-check correctness properties.

Deferred until fallback-view is built (user decision for this design): the 2D presentation of Generic_Equipment through the Fallback_View's generic entries (Dependencies item 6; fallback-view Requirement 3) and Requirement 7, criterion 4 (the Fallback_View load, update, and expansion times at the generic scale). fallback-view builds on vm-operations, and neither has a design or code yet. These parts take effect once fallback-view is built and are out of this spec's tasks and testing strategy. The same deferral covers the Fallback_View entry of a Storage_Resource in Requirement 12, criterion 7. Everything else in `requirements.md` is in scope.

Out of scope by the spec itself: Operations on Generic_Resources, Components, Links, Association_Kinds, and relationships to other Hall_Items (Requirement 1, criterion 5; decisions item 10). The Generic_Extension declares none of these, so vm-operations offers no Operation on Generic_Equipment and the Front_Panel shows the details only.

### Changes to shared code

The Generic_Extension needs the following changes outside its own package. Each is stated so that it serves every Extension, kind, or provider, and none names the Generic_Extension (Requirement 8, criterion 3).

| Where | Change | Why it is generic | Design choice |
|---|---|---|---|
| `@rackwalk/contract` | `ProviderResource`, `AwsResourceReadClient`, `AzureResourceReadClient`: an SDK-free record of one listed provider resource and the two read-client interfaces that list them | Any Extension with a fallback kind or a list-based reader can type its reader against them without importing the backend | 3 |
| `@rackwalk/contract` | `RawExtensionItems.incompleteReads?: IncompleteRead[]`: a reader may report a partial list, or values that it could not read, such as zones, without failing | Any reader of any kind can report incomplete data | 4 |
| `@rackwalk/contract` | `zoneOrRegion` moves here from `backend/src/adapters/production-adapter.ts`; the backend imports it from the contract | One rule for "the zone, or an Availability_Zone named after the Region" for every reader | 11 |
| `ProductionAdapter` (backend) | Folds the `incompleteReads` that readers report, one record per kind and Region; finds the reader of each kept fallback resource through a map built once; passes a provider-id comparison option to the classifier | Applies to every reader and every fallback resource | 4, 10, 15 |
| `classifyFallbackResources` (backend) | Optional case-insensitive comparison of provider identifiers | Chosen by the provider registration, applied to all fallback resources | 10 |
| `AwsClient` (backend) | Resource Explorer sender, `listResources()`, and an `AwsRequestError` that names the service; refused-read codes per service | Any AWS reader can use the list; the classification rule is per service, not per Extension | 7, 8 |
| `AzureClient` (backend) | Resource Manager and Resource Graph APIs and `listResources()`, which reports whether the zones could be read | Any Azure reader can use the list | 9 |
| Simulated_Adapter fault pool (backend) | An item that reports none of the Health_Signals that its kind's fault values name is left out of the fault pool. This amends hall-model design choice 12; hall-model `design.md` must record the amendment (a task does that) | Applies to every kind of every Extension | 6 |
| Appearance registry (client) | `FaceLabel` gains an optional `field`, `maxLength`, and `keep`; `MarkerPattern` gains `dot-grid-band`; `equipment-instances.ts` resolves a field label per item | Any Extension's appearance can draw a field value or use the new marker pattern | 12 |
| Bench harness (backend `bench/`) | `scale-hall.ts` takes a profile, `fixture` or `generic` | A second Data_Hall at a scale target, built from the same machinery | 16 |
| Build wiring | New package, tsconfig references, backend dependencies, `EXTENSION_MODULES` | Follows `rackwalk-tech.md` | 1 |
| `@rackwalk/contract` (storage amendment) | `STORAGE_TYPES` and `isStorageType` in a new `storage-types.ts`, exported from the index | One list that the Generic_Extension and the client mapping both read; no field of `ExtensionDeclaration` | 17 |
| `@rackwalk/contract` (storage amendment) | `type LeftOutCheck = (providerType: string) => boolean`; optional `isLeftOut` on `ProviderReadContext` and on `SimulationInput` | Any reader or generator that reads resources by provider type can apply the Cloud_Connection's list | 19 |
| Backend (storage amendment) | `buildLeftOutCheck` in a new `adapters/left-out-check.ts`; `classifyFallbackResources` uses it; `ProductionAdapter.#runReader` and `generateWorld` pass `isLeftOut` | One comparison for the fallback kind and for every reader and generator that receives the check | 19, 20 |
| Client (storage amendment) | `MarkerPattern` gains `stacked-bar-band`; the Legend gains its words; the storage category of `resource-categories.ts` takes `STORAGE_TYPES` from the contract | Any appearance can use the pattern; the mapping keeps no second list | 26, 27 |
| Bench harness (storage amendment) | The `generic` profile counts Generic_Resources and Storage_Resources and their Racks apart | Same profile machinery | 30 |

## Architecture

### Where the pieces live

```mermaid
flowchart TB
  subgraph contract["@rackwalk/contract"]
    PR[ProviderResource<br/>AwsResourceReadClient<br/>AzureResourceReadClient]
    ZOR[zoneOrRegion]
    REI[RawExtensionItems.incompleteReads]
    ST[STORAGE_TYPES, isStorageType<br/>LeftOutCheck, isLeftOut]
  end

  subgraph gen["@rackwalk/extension-generic (new package)"]
    DECL[declaration.ts<br/>ExtensionDeclaration, GENERIC_KINDS]
    HEALTH[health.ts<br/>status conditions]
    SIM[simulation.ts<br/>resource generator]
    PAWS[provider/aws.ts<br/>reader + mapping]
    PAZ[provider/azure.ts<br/>reader + mapping]
    IDX[index.ts<br/>genericExtension module]
    SPLIT[storage.ts<br/>splitStorage]
  end

  subgraph backend["@rackwalk/backend"]
    MODS[extensions/modules.ts<br/>EXTENSION_MODULES]
    REG[Extension_Registry]
    AWSC[adapters/aws/client.ts<br/>AwsClient.listResources]
    AZC[adapters/azure/client.ts<br/>AzureClient.listResources]
    PROD[ProductionAdapter<br/>stages, incompleteReads, source map]
    CLASS[fallback-classifier.ts<br/>case option]
    LOC[left-out-check.ts<br/>buildLeftOutCheck]
    SIMAD[Simulated_Adapter<br/>generate + fault pool]
  end

  subgraph client["@rackwalk/client"]
    GAPP[extensions/generic/appearances.ts<br/>generic-unit, generic-rack]
    GTHREE[extensions/generic/three-appearances.ts]
    RCAT[extensions/generic/resource-categories.ts]
    EQI[render-model/equipment-instances.ts<br/>field labels]
  end

  contract --> gen
  IDX --> MODS
  MODS --> REG
  AWSC --> PAWS
  AZC --> PAZ
  PAWS --> PROD
  PAZ --> PROD
  PROD --> CLASS
  SIM --> SIMAD
  GAPP --> EQI
  GTHREE --> EQI
  ST --> SPLIT
  ST --> RCAT
  SPLIT --> PAWS
  SPLIT --> PAZ
  SPLIT --> SIM
  LOC --> CLASS
  LOC --> PROD
  LOC --> SIMAD
```

The new package depends only on `@rackwalk/contract`, the rule for every Extension package in `rackwalk-tech.md`. The backend declares `@rackwalk/extension-generic` and the three provider SDKs that the resource reads need (design choice 2). The client registers the generic appearances through `buildAppearanceRegistry`, beside the Compute client part.

### How a generic read flows (AWS and Azure)

The Production_Adapter runs the enabled Extensions' readers in two stages: the Compute_Extension's readers first, which give the Regions, zones, and VMs, then every other Extension's readers at once with the resulting `ComputeItems` (`ProductionAdapter.retrieveInventory`). The Generic_Extension's reader runs in the second stage. It ignores `ComputeItems` and calls the client's `listResources()`. The readers of the second stage run in parallel (`Promise.all` in `#runStage`), so the generic reader never sees the items of another second-stage reader, such as a future Network_Extension reader. Removing resources that something else reports therefore happens after both stages, in `#assemble`, where every reader's items are known.

```mermaid
sequenceDiagram
  participant PA as ProductionAdapter
  participant GR as generic reader (extension)
  participant CL as AwsClient / AzureClient
  participant P as provider

  PA->>GR: read({ client: CL, compute, isLeftOut })
  GR->>CL: listResources()
  CL->>P: list the account's resources (paged)
  P-->>CL: resources (+ indexes per Region, AWS; zones, Azure)
  CL-->>GR: { resources, incompleteRegions } (AWS) or { resources, zonesUnavailable } (Azure)
  GR->>GR: splitStorage: Storage_Types to Storage_Resource entities, Left_Out_Check applied (design choice 18)
  GR-->>PA: RawExtensionItems { entities (Storage_Resource), fallbackResources, incompleteReads }
  PA->>PA: fold incompleteReads (one per kind and Region)
  PA->>PA: #assemble: classifyFallbackResources over every reader's items
```

The classifier that removes resources already reported as something else, and resources of an excluded type, is hall-model's `classifyFallbackResources` (hall-model design Property 31; hall-model Requirement 9, criteria 29 and 31). The Generic_Extension adds no rule to that classifier; design choice 10 adds a comparison option that the Azure registration selects. Since the storage amendment, the generic reader splits its listings between its own two kinds before it returns them: a listing of a Storage_Type becomes a Storage_Resource entity, and every other listing stays a fallback resource for the classifier (design choice 18).

### Design choices

These numbered choices record the points this spec decides. Later text and tasks cite them as "design.md, design choice N". Choices 1 to 6 keep their earlier numbers; choices 7 to 16 are new. Choices 17 to 30 come with the storage amendment and follow choice 16.

1. **A package of its own; the client part lives in the client package.** The Generic_Extension is the first Extension in its own workspace package, `@rackwalk/extension-generic`, with `src/declaration.ts`, `src/health.ts`, `src/simulation.ts`, `src/provider/aws.ts`, `src/provider/azure.ts`, and `src/index.ts`, which assembles the `ExtensionModule`. It depends only on `@rackwalk/contract` at run time. The steering layout also places a `client/` folder in an Extension package, but the appearance-registry interfaces (`ClientExtensionPart`, `EquipmentAppearance`, `OverviewAppearance`, `FaceMarker`, `FaceLabel`) and the three.js interface (`ThreeAppearancePart`) live in `@rackwalk/client`, and an Extension package may not depend on `@rackwalk/client`. Moving those interfaces into the contract would redesign hall-view's registry, so the Generic_Extension's client part lives in `@rackwalk/client/src/extensions/generic/`, beside `src/extensions/compute/`, as hall-view design choice 9 did for the Compute client part. The client restates the identifiers `generic-unit` and `generic-rack` and the field name `providerType` as constants, as the Compute client part restates `compute-*`, so `@rackwalk/client` takes no new workspace dependency. The package setup is in "Package setup" below.

2. **Resource reads live in the backend provider clients; the mapping lives in the extension.** A Provider_Support reader receives a pre-built client and never a credential (contract `ProviderReadContext`). So the AWS Resource Explorer calls and the Azure calls are added to `AwsClient` and `AzureClient`, which hold the Cloud_Connection's credentials, the endpoint resolution, the pagination, and the error classification. Each client gains a `listResources()` that returns SDK-free `ProviderResource` records and, for AWS, the Regions whose list may be incomplete. The extension's `provider/aws.ts` and `provider/azure.ts` hold the `ProviderKindReader` for the Generic_Resource kind: they call `client.listResources()` and map each record to a `RawFallbackResource` by the Requirement 4 table. This matches how the Compute_Extension's EC2 and ARM compute calls live in the clients while `readAwsVms` and `readAzureVms` hold the mapping. The backend gains three SDK dependencies: `@aws-sdk/client-resource-explorer-2` (`^3.1179.0`, the line of the pinned AWS SDK v3 packages), `@azure/arm-resources` (`^8.0.0`), and `@azure/arm-resourcegraph` (`^5.0.0`, design choice 9). The extension package imports none of them.

3. **A shared `ProviderResource` record and read-client interfaces, in the contract.** So that the extension can type its readers without importing the backend, `@rackwalk/contract` gains `ProviderResource` and the interfaces `AwsResourceReadClient` and `AzureResourceReadClient`, each with one `listResources()` method (shapes in Data Models). The backend declares `class AwsClient implements ProviderClient, AwsResourceReadClient` and `class AzureClient implements ProviderClient, AzureResourceReadClient`, so the compiler checks both. The extension's Provider_Supports are `ProviderSupport<AwsResourceReadClient>` and `ProviderSupport<AzureResourceReadClient>`. `ProviderSupport` takes its client type bivariantly, so each is assignable to `ProviderSupport`, as the Compute_Extension's `ProviderSupport<AwsVmReadClient>` is.

4. **A reader may report a non-failing incomplete read, one record per kind and Region.** AWS Resource Explorer gives a partial list, with no error, for a Region where the account has no index of its own (Requirement 4, criterion 6; decisions item 13). `RawInventory.incompleteReads` carries such records (hall-model design choice 17), but the Production_Adapter builds them today only from refused reads that a reader throws. This spec adds the optional field `incompleteReads` to `RawExtensionItems`. When a reader succeeds, `#runStage` appends each record of its `incompleteReads` unless a record with the same `kind` and the same `region` (both compared with absent as a value of its own) is already there. The existing refused-read path stays as it is: it keeps one record per kind, which matches its records today, since a refused reader rejects as a whole and gives at most one Region (administration Requirement 2, criterion 25). The two paths never run for the same reader in one read, because a reader either throws or returns. The AWS generic reader turns each entry of `incompleteRegions` into one `IncompleteRead { kind: Generic_Resource, region, problem }`, so two Regions without an index give two records. The Azure generic reader uses the same path for the missing zones of Requirement 4, criterion 7: where `listResources()` gives `zonesUnavailable: true`, it returns its resources and one `IncompleteRead { kind: Generic_Resource, problem }` without a Region, because the Resource Graph query covers the whole subscription. `IncompleteRead.region` is optional, and `incompleteDataOf` copies a Region only where the record has one, so the `incomplete-data` problem names the Cloud_Connection (its `connectionId`) and the kind and no Region, as criterion 7 asks. The zones record cannot be mistaken for a refused read of the list. The two have the same kind and no Region, but a refused list makes the client reject before Resource Graph is asked (design choice 9), so one read gives at most one of them, and their problem texts differ (Components and Interfaces, "The Provider_Supports"). Normalization already turns every entry into its own `incomplete-data` problem (`incompleteDataOf` in `inventory/normalize.ts`). The Inventory_Service replaces the `incomplete-data` problems of the full read before with those of each successful full read, and a failed retrieval keeps them (hall-model design choice 17; `FullRefresh.incompleteData` in `sync/apply-refresh.ts`). So a record of either kind stays while the cause lasts and disappears with the first successful full read that no longer reports it, for example once Resource Graph answers again or the Region has an index. A read on request (`readOne`) carries no `incomplete-data` problem and leaves the records standing. The doc comments of `IncompleteRead` (contract `adapter.ts`) and `IncompleteData` (contract `records.ts`) name Requirement 4, criterion 6 only and gain criterion 7. The Simulated_Adapter ignores the field and reports no record, as hall-model design choice 17 states.

5. **Field keys `providerType` and `tags`; `tags` is a list of `name=value` strings.** The field keys are camelCase, as the Compute fields are (`powerState`, `vcpuCount`), with the labels "Provider type" and "Tags". A declared field value is a scalar or a list of scalars (`FieldValueType`), and a map of tag names to values is neither. So `tags` is a `string-list`, each entry `"<name>=<value>"`, in the order of the names (UTF-16 code unit order). The field is JSON-safe and deterministic, and the Search_Service matches a search term against each list entry (`foldedTexts` in `search/search-service.ts`), so a search for a tag value or a `name=value` pair finds the resource (Requirement 5, criterion 5). `providerType` is a `string` field.

6. **The fault pool leaves out items that report none of their fault's signals (amends hall-model design choice 12).** The Simulated_Adapter's fault pool (`#faultPool` in `adapters/simulated/schedule.ts`) holds every item of a kind with declared fault values, and a fault adds a fault signal that the item does not report (`applyFault`). A Generic_Resource without a status would then report `status: warning` or `fault` during the fault, which Requirement 6, criteria 4 and 5 rule out. The pool is refined: an item enters only where it reports at least one of the Health_Signals that the `degraded` or `critical` values of its kind's fault type name. A no-status Generic_Resource reports no `status`, so it never enters the pool, and every resource fault lands on a Generic_Resource that reports a status (Requirement 6, criterion 5). The rule is generic and also takes effect for other kinds: the fixture Extension's fallback resources without a Health_Signal (one in five, `generateResources` in `test/support/fixture-extension.ts`), its appliance listings that stay fallback resources while the appliances are not reported, and its uncabled Fixture_Ports, which report no `linkState` and no `errorRate`, leave the pool. The weighting by kind of hall-model design choice 12 stays, counted over the items in the pool. Because the pool changes, the item that a fault slot draws for a given seed changes too. Test consequences are listed in the Testing Strategy. hall-model `design.md` must record this amendment to its design choice 12.

7. **How the AWS client reads the resource list.** `AwsClient.listResources()`:
   1. Lists the account's Resource Explorer indexes with `ListIndexes` in the client's home Region (`homeRegion`, default `us-east-1`), with `MaxResults: 100` (the maximum the API allows), paging on `NextToken`. `ListIndexes` lists the index of every Region of the account, each with its Region and its type `LOCAL` or `AGGREGATOR` ([ListIndexes](https://docs.aws.amazon.com/resource-explorer/latest/apireference/API_ListIndexes.html)).
   2. Reads the account's enabled Regions with the existing `regions()` (`DescribeRegions`).
   3. Where an `AGGREGATOR` index exists, calls `ListResources` in that index's Region without a `ViewArn`, so Resource Explorer uses the Region's default view, whose results cover every Region with an index ([aggregator index](https://docs.aws.amazon.com/resource-explorer/latest/userguide/manage-aggregator-region.html)).
   4. Without an aggregator index, or where the aggregator Region's request is refused (design choice 8), calls `ListResources` in each Region that has an index, with that Region's default view. A refusal in one Region marks that Region incomplete and the other Regions still give their resources (administration Requirement 2, criterion 25: report every item that the refused request does not withhold). Any other error rejects the whole read.
   5. Pages every `ListResources` call with `MaxResults: 500` and follows `NextToken` until it is absent, through the client's existing `#pages`, which also stops on a repeated token. The API gives no `NextToken` when `MaxResults` is 1000, which would stop the list after the first 1,000 resources ([ListResources](https://docs.aws.amazon.com/resource-explorer/latest/apireference/API_ListResources.html)). 500 keeps the request count at 40 for 20,000 resources.
   6. Reports as incomplete, following the Requirement 4 table literally, each enabled Region for which `ListIndexes` lists no index, `LOCAL` or `AGGREGATOR`, and each Region whose own request was refused in step 4. A Region with an index of its own is complete, also without an aggregator index, because step 4 then reads it directly. A Region without an index of its own is incomplete even where some of its resources reach the list, because the table names the index of the Region and not the data.
   7. Maps each Resource Explorer `Resource` to a `ProviderResource`: `id = Arn`, `providerType = ResourceType`, `region = Region` (left out where absent or empty), no zones, no name, and `tags` from the `tags` property (`Properties` entry with `Name: "tags"`, whose `Data` is a list of `{ Key, Value }`) where the view includes that property, otherwise `{}`. A resource listed by several Regions' views appears more than once; the classifier keeps one listing per identifier.
   The Region `global`, which the reader gives a resource that Resource Explorer reports without a Region, is no AWS Region that `DescribeRegions` lists, so it is never reported incomplete (open point in the report). `AwsSdk` gains `resourceExplorer(region, credentials)`, which builds a `ResourceExplorer2Client` for one Region, and the client keeps one such client per Region beside its EC2 clients, dropping both maps when the credentials change. Its sender type `AwsResourceExplorerReadSender` admits `ListIndexesCommand` and `ListResourcesCommand` only, so no request through it can change anything (administration Requirement 2, criterion 7). The credentials need the actions `resource-explorer-2:ListIndexes` and `resource-explorer-2:Search`, which `ListResources` requires.

8. **AWS errors name the service, and the refused codes are per service.** `AwsRequestError` gains `service: "EC2" | "Resource Explorer"`, and its message and every problem text name it ("The Resource Explorer request ListResources in eu-west-1 failed"). `classifyRequestError` classifies a request as a refused read where the service is EC2 and the code is `UnauthorizedOperation` (unchanged), or the service is Resource Explorer and the code is `AccessDeniedException` (HTTP 403, the credentials lack the permission) or `UnauthorizedException` (HTTP 401, the Region has no default view or the caller may not use it, per the ListResources reference). The authentication codes, such as `UnrecognizedClientException` and `InvalidClientTokenId`, and the rate-limit codes, `ThrottlingException` among them, apply to both services as today. Every other code, such as `InternalServerException` or `ValidationException`, is a provider error. The rule is keyed on the service, so an EC2 request keeps exactly its current classification: an EC2 answer with `AccessDeniedException` or `UnauthorizedException`, if one ever came, would still be a provider error. `UnauthorizedException` is a refusal and not an authentication error, because Resource Explorer answers it to valid credentials (missing view), while a rejected credential answers one of the authentication codes. A refused `ListIndexes` or a refused `DescribeRegions` inside `listResources()` rejects the reader, and the Production_Adapter records one refused read for the Generic_Resource kind and completes the retrieval with the VMs. A refused `ListResources` never rejects the reader: the aggregator Region's refusal switches to per-Region reads, and a Region's own refusal marks that Region incomplete (design choice 7).

9. **The Azure client reads the list from Resource Manager and the zones from Resource Graph (Requirement 4, the table and criteria 5 and 7; decisions item 18, a user decision of 2026-11-28).** `AzureClient.listResources()` lists the subscription's resources with Azure Resource Manager `Resources - List` (`@azure/arm-resources` 8, `ResourceManagementClient.resources.list()`, which pages through `nextLink`), as the Requirement 4 table states. That list has no `zones` field: `GenericResourceExpanded` carries `id`, `name`, `type`, `location`, `tags`, and others, but no zones ([Resources - List](https://learn.microsoft.com/en-us/rest/api/resources/resources/list)). The table takes the zones from Azure Resource Graph, which queries the resources that Resource Manager manages (`@azure/arm-resourcegraph` 5, `ResourceGraphClient.resources`). The client queries it with `resources | where isnotnull(zones) and array_length(zones) > 0 | project id, zones` for the subscription, 1,000 rows per page, following the skip token, after the Resource Manager list has been read. It keys the answer by the lower-cased resource id and gives each listed resource the zones of its id. The result is `{ resources, zonesUnavailable }`:
   - Where Resource Graph answers, `zonesUnavailable` is `false`.
   - Where Resource Graph refuses the query for lack of permission (an error that `classifyAzureError` classifies as a refused read, `AuthorizationFailed`), the client does not reject. It returns every resource of the list without zones and `zonesUnavailable: true`. The generic reader then places every resource in the Availability_Zone named after its Region and reports one record that the zones are missing (Requirement 4, criterion 7; design choice 4). The table's row "The list of a Region is incomplete" stays "never" for Azure, because the list itself is complete.
   - Any other Resource Graph error, such as an authentication error, a rate-limit response, or a provider error, rejects the read as a Resource Manager error of the same class would.
   - Where Resource Manager refuses the list itself, the client rejects before it queries Resource Graph, so a refused list and missing zones never come from the same read.

   Resource Graph is updated shortly after Resource Manager, so a new zonal resource can stand in the Region-named zone until a later refresh moves it (decisions item 18). The credentials of the Cloud_Connection need read access to the resources, which Resource Graph honours as Resource Manager does. `AzureApis` gains `resources` and `resourceGraph`, and `createAzureSdkApis` builds a `ResourceManagementClient` and a `ResourceGraphClient` from the same credential and endpoint options as the compute client. Tests pass fakes through `AzureClientInput.createApis`, as today. npm lists `@azure/arm-resourcegraph` 5.0.0 and `@azure/arm-resources` 8.0.0 as the latest versions, so the ranges `^5.0.0` and `^8.0.0` of design choice 2 stay.

10. **Azure provider identifiers compare without case.** `classifyFallbackResources` compares provider identifiers exactly. Azure resource ids are case-insensitive, and different ARM APIs can give different casing, for example of the resource group segment, so a VM that the compute API reports could also stay in the list as a Generic_Resource. The classifier input gains `caseInsensitiveProviderIds?: boolean`. Where it is true, the classifier compares and de-duplicates provider identifiers by their lower-cased form (`toLowerCase()`, which covers the ASCII characters that ARM ids use), and keeps the listing's own identifier in the result. `ProductionAdapterInput` gains `providerIdComparison?: "exact" | "case-insensitive"` (default `exact`), which `#assemble` passes on for every fallback resource of every reader. The Azure registration sets `case-insensitive`; AWS ARNs and the Simulated_Adapter stay exact. The comparison runs in `#assemble`, after both stages, against every provider identifier that any reader reported as an entity, Component, or Link, so it also covers items of a later second-stage Extension, such as Azure network interfaces that a Network_Extension reports as Virtual_Interfaces. While the Compute_Extension is disabled, no reader reports VMs, so the Azure VMs stay Generic_Resources (hall-model Requirement 9, criterion 29). Filtering by provider type in the generic reader would remove VMs also while the Compute_Extension is disabled, which is why the rule matches identifiers and not types. The option belongs to the provider registration and applies to all fallback resources, so it is a core option and not a Generic_Extension rule (Requirement 8, criterion 3).

11. **`zoneOrRegion` moves to the contract.** The rule "the provider's zone, or an Availability_Zone named after the Region" lives in `backend/src/adapters/production-adapter.ts`, which the extension cannot import. It moves unchanged to `@rackwalk/contract` (beside the raw item types), and `production-adapter.ts`, `aws/client.ts`, and `azure/client.ts` import it from there. The Azure generic reader uses it for every resource that does not have exactly one zone (decisions item 12).

12. **A face label drawn from a field, a new marker pattern, and a free Overview_Map look.** Requirement 5, criterion 2 asks for the provider type as a label on the front of each item. Today `FaceLabel` holds only static `text`, and `equipment-instances.ts` draws that text for every item of the kind. The client changes, all generic:
    - `FaceLabel` gains `field?: string` (a field of the represented entity whose value the label draws), `maxLength?: number` (default 24 characters), and `keep?: "start" | "end"` (default `start`). `text` stays and is drawn where the entity has no usable value of the field.
    - `equipmentInstance` resolves the label per item: a string value as it is, a number or boolean through `String`, a list as its entries joined with ", ", and `text` where the value is absent or empty. A value longer than `maxLength` code points is cut to `maxLength - 3` code points with `...` before it (`keep: "end"`) or after it (`keep: "start"`); `...` is three ASCII dots, which the glyph atlas holds. A label of more than 16 code points is drawn at an em height of `16 / length` times the normal label height, so 24 code points take the width of 16 at normal height. At the label's em of at most `LABEL_MAX_HEIGHT` (0.025 m) and an estimated average advance of 0.55 em, 16 code points take about 0.22 m, which fits the about 0.3 m between the marker text and the right edge of a 0.6 m wide face (`RACK_WIDTH`). The task checks the fit in the Hall_View and adjusts the two constants where the font's advance differs. A character outside `ATLAS_CHARSET` (printable ASCII and Latin-1) is drawn as `FALLBACK_GLYPH` (`?`) by `layoutText`, as today. The rebuild of an item's instance after a change of its entity (`rebuildEquipmentInstances`) reads the new value, as it reads the Power_State today.
    - `MarkerPattern` gains `dot-grid-band`: a band filled with a square grid of round dots inside a thin outline.
    - The `generic-unit` appearance: face style `generic` (a flat plate with a thin inner border line 4 mm inside the edge, unlike the bevel of the `server` style), the marker `{ pattern: "dot-grid-band", weight: "regular", text: "RES", faces: front and rear }`, and the label `{ text: "Resource", field: "providerType", keep: "end", faces: front }`. The dot grid differs in shape from the VM_Marker's diagonal hatch band, and "RES" differs from "VM" in letters and length, so Generic_Equipment differs from VM_Servers and from Host_Servers (which have no marker) without colour, on both faces (Requirement 5, criterion 2). `keep: "end"` keeps the most specific part of a provider type, which both providers put last (`Microsoft.Network/networkSecurityGroups` → `...k/networkSecurityGroups`, `ec2:volume` unchanged). The full value stays on the Front_Panel and the tooltip through the display mark of `providerType` (Requirement 5, criterion 4).
    - The `generic-rack` Overview_Map look is outline `dashed` with pattern `dots`. Host_Rack is `solid`/`none`, VM_Rack `double`/`none`, and the plain cell `dotted`/`none`, so the pair is free, and the registry's `same-overview-look` check accepts it (Requirement 5, criterion 3).
    - `GENERIC_THREE_PART` (`three-appearances.ts`) provides the `generic` face material and the `dot-grid-band` marker material, registered in `bootstrap-three.ts` beside `COMPUTE_THREE_PART`.

13. **The simulation generator is deterministic and draws no random number.** The generator fixes the order and the rules that Requirement 6 leaves open, so that Property 4 can assert them:
    - Order: the Regions in the order of `compute.regions`; in each Region, its Availability_Zones in the order of `compute.availabilityZones`, `resourcesPerAvailabilityZone` resources each, then `resourcesPerDataHallWithoutZone` resources with `availabilityZone: "none"`.
    - Index: each resource of a Data_Hall has an index `i` from 0 in that order. The index restarts at 0 in each Data_Hall, so the resources of one Region do not depend on the other Regions.
    - Provider type: `PROVIDER_TYPES[i mod 5]` with `PROVIDER_TYPES = ["disk", "database", "load balancer", "storage bucket", "queue"]` (Requirement 6, criterion 3).
    - Status: for the percentage `p` without a status and `n` resources in the Data_Hall, resource `i` reports no status exactly where `floor((i + 1) × p / 100) > floor(i × p / 100)`, and every other resource reports `status: "ok"`. Exactly `floor(n × p / 100)` resources of the Data_Hall go without a status, spread evenly through the order (Requirement 6, criterion 4).
    - Values: `providerId` `sim:generic:<region>:<i>`, name `<region>-<provider type with spaces as hyphens>-<i + 1>`, fields `{ providerType, tags: ["simulated=true"] }`.
    - The generator draws nothing from `input.random`, so the same inputs give the same resources (hall-model Requirement 1, criterion 6). With the Compute_Extension disabled, `generateWorld` still fills `compute.regions` and `compute.availabilityZones` from the settings and gives an empty `entities` list (`adapters/simulated/generate.ts`, step 1), so the generator makes the same resources.
    - With one Region of 4 Availability_Zones, 4,500 per zone, and 2,000 without a zone, the generator makes 4 × 4,500 + 2,000 = 20,000 generated resources in one Data_Hall (Requirement 6, criterion 6). Since the storage amendment, the indexes `i mod 5` of 0 (disk) and 3 (storage bucket) give Storage_Resources (design choice 25), so 2 of every 5 are Storage_Resources: per zone 1,800 of 4,500, and 800 of the 2,000 without a zone, which gives 12,000 Generic_Resources and 8,000 Storage_Resources.

14. **A read on request of a Generic_Resource re-lists the account, and this is accepted.** `ProductionAdapter.readOne` reads a fallback resource by running its reader again and selecting the item, because a `ProviderKindReader` has no single-item read. For a Generic_Resource that is a whole `listResources()`: on AWS about 40 Resource Explorer requests per 20,000 resources plus `ListIndexes` and `DescribeRegions`, on Azure about 20 Resource Manager pages and one Resource Graph query. The only caller of `readOne` is `StateSync.requestCurrentState`, which vm-operations calls for the target of an Operation (`sync/state-sync.ts`). Generic_Resources have no Operations (Requirement 1, criterion 5), so no read on request targets one in this release. A single-item read would need, on Azure, the api-version of each resource type for `resources.getById`, and on AWS a filtered `Search`; neither pays for itself without a caller. A later spec that reads Generic_Resources on request adds a single-item read to the reader.

15. **The reader of each kept fallback resource is found through a map.** `#assemble` today finds the stage of each kept fallback resource by scanning every stage's `fallbackResources` for it, which at 20,000 resources is about 2 × 10⁸ comparisons. While it collects the candidates, `#assemble` records the first source (`support`, `reader`) of each provider identifier in a `Map`, and the loop over the kept resources looks the source up there. The work is linear in the number of listed resources.

16. **The bench harness takes a profile.** `bench/support/scale-hall.ts` enables the Compute_Extension and the fixture Extension, whose declaration has the fallback kind `FIXTURE_KINDS.resource`. Enabling the Generic_Extension beside it would abort startup, because at most one fallback kind may be enabled (hall-model Requirement 9, criterion 30). Its 1,000-change rounds are built from fixture kinds. `scale-hall.ts` therefore gains a `ScaleHallProfile`, `fixture` (default, unchanged) or `generic`, which `scaleHallConfig`, `createScaleHall`, and `startScaleHall` take, and which both benchmarks read from the environment variable `RACKWALK_BENCH_PROFILE`. The profile gives the module list, the `extensions` section, the Simulated_Adapter counts, the counts that the benchmark checks before it measures, and the change mix of a round. The `generic` profile (Requirement 7; decisions item 17):
    - modules `[computeExtension, genericExtension]`, so the Compute_Extension and the Generic_Extension are the only enabled Extensions;
    - one Region of 4 Availability_Zones, 500 Hosts and 5,000 VMs per zone (the 2,000 Hosts and 20,000 VMs of the scale target), Migration_Rate and Fault_Rate 0, and the Generic counts `resourcesPerAvailabilityZone: 4500`, `resourcesPerDataHallWithoutZone: 2000`, `percentWithoutStatus: 0`, so every Generic_Resource reports a status and a round can change it;
    - expected counts: 2,000 Hosts, 20,000 VMs, 12,000 Generic_Resources and 8,000 Storage_Resources (design choice 30), and at least 302 Generic_Racks and 200 Storage_Racks, 502 in all: per zone 68 Generic_Racks for 2,700 and 45 Storage_Racks for 1,800, and for the resources without a zone 30 Generic_Racks for 1,200 and 20 Storage_Racks for 800, at 40 Rack_Slots each, more only where a Row boundary leaves a Rack part-filled. The benchmark checks these counts as lower bounds and reports them;
    - a round of 1,000 changes: 500 VMs to `status: fault`, 250 Generic_Resources and 250 Storage_Resources to `status: warning`, each round other items (`spread` with strides of 40).
    The probe, the waiting, and the sign-in stay as they are. The Generic module list comes from `@rackwalk/extension-generic`, which the backend declares.

### Storage amendment

The storage amendment of 2026-12-02 gives the storage of an account Racks of its own (Requirements 9 to 12; decisions items 19 to 34). A resource whose provider type is a Storage_Type is a Storage_Resource, an ordinary entity of a second entity kind of the Generic_Extension. It is drawn as Storage_Equipment in a Storage_Rack, and in every other respect it is handled like a Generic_Resource. Three facts of the current code shape the design:

- An Equipment_Kind names one entity kind (`EquipmentKindDecl.entityKind` in `contract/src/extension.ts`), and the fallback kind has one Equipment_Kind (hall-model Requirement 9, criterion 29). A Rack_Kind of its own therefore needs an entity kind of its own that is not the fallback kind. Its items travel as `RawEntity` in `RawExtensionItems.entities`, not as `RawFallbackResource` (decisions item 19).
- The Cloud_Connection's list of types to leave out reaches only `classifyFallbackResources` today. A Provider_Support reader receives only `ProviderReadContext { client, compute }`, and a simulation generator only `SimulationInput { compute, counts, random, hideHosts? }`. Both type names exist as the requirements and decisions item 27 name them.
- The Layout_Mapper already places Equipment whose Equipment_Kind changed as new: `keepPlacements` in `layout/map-layout.ts` skips a stored placement where `placement.equipmentKind !== item.equipmentKind`. `compareRackKinds` orders new Racks by declared position and then by the code-unit order of the Rack_Kind names. Placement needs no change to the Layout_Mapper.

The flow of a read with the amendment:

```mermaid
flowchart LR
  L[provider list<br/>or generated resources] --> M[map by the Requirement 4 table<br/>or design choice 13]
  M --> S{splitStorage<br/>isStorageType?}
  S -- "Storage_Type, not left out" --> E[RawEntity<br/>kind Storage_Resource]
  S -- "Storage_Type, left out" --> X[nothing]
  S -- "other type" --> F[RawFallbackResource]
  F --> C[classifyFallbackResources<br/>reported ids, buildLeftOutCheck]
  E --> R[reported provider ids]
  R --> C
  C --> G[Generic_Resource]
  E --> N[normalize: Storage_Resource entity]
```

17. **One list of Storage_Types in the contract (Requirement 10, criteria 1, 3, 5, and 6; decisions item 26).** A new file `packages/contract/src/storage-types.ts`, exported from `contract/src/index.ts`, holds:
    ```ts
    export const STORAGE_TYPES = [
      "s3:bucket", "ec2:volume", "elasticfilesystem:file-system", "fsx:file-system",
      "Microsoft.Storage/storageAccounts", "Microsoft.Compute/disks", "Microsoft.NetApp/netAppAccounts",
      "disk", "storage bucket",
    ] as const;
    export function isStorageType(providerType: string, storageTypes: readonly string[] = STORAGE_TYPES): boolean;
    ```
    `isStorageType` compares the `toLowerCase()` forms of the type and of each entry, the same comparison as `typeKey` in the client's `resource-categories.ts`. For the default list it builds a lower-cased `Set` once. The list is no field of `ExtensionDeclaration`, so the type and the startup checks of hall-model Requirement 9 stay unchanged. The contract already holds constants of single Extensions (`COMPUTE_KINDS`, `NETWORK_STATE`), and it is the only package that both `@rackwalk/extension-generic` and `@rackwalk/client` may import (`rackwalk-tech.md`; `client/package.json` depends on `@rackwalk/contract` only). The `storageTypes` parameter exists so that properties can vary the list (Requirement 6, criterion 9; Requirement 11, criterion 10). Production code always uses the default.

18. **`splitStorage`, one pure function in the Generic_Extension (Requirement 4, criterion 8, Requirement 6, criterion 8, and Requirement 10, criteria 2, 3, 4, and 7).** A new file `packages/extension-generic/src/storage.ts` exports:
    ```ts
    export interface StorageSplitOptions {
      readonly storageTypes?: readonly string[];   // default STORAGE_TYPES
      readonly isLeftOut?: LeftOutCheck;           // default: nothing is left out
    }
    export function splitStorage(
      resources: readonly RawFallbackResource[],
      options?: StorageSplitOptions,
    ): { entities: RawEntity[]; fallbackResources: RawFallbackResource[] };
    ```
    Rules, over the resources in input order:
    - A resource whose `providerType` is no Storage_Type goes unchanged into `fallbackResources`. `classifyFallbackResources` later applies the list of types to leave out, the reported identifiers, and the de-duplication to it, as today.
    - A resource whose `providerType` is a Storage_Type and that `isLeftOut` marks as left out gives nothing, and its provider identifier gives no Storage_Resource from any other listing.
    - Any other resource of a Storage_Type gives one `RawEntity` with `kind: Storage_Resource` and the resource's `providerId`, `name`, `region`, `availabilityZone`, `healthSignals`, and `fields`, so that a resource reports the same values whichever kind it has (Requirement 6, criterion 9; Requirement 4, criterion 9). A provider identifier that already gave a Storage_Resource gives none again, so the first listing is kept. Identifiers compare exactly. The entities are ordered by provider identifier in UTF-16 code unit order, as the classifier orders its result.
    The de-duplication is needed because AWS Resource Explorer lists a resource once for each Region view that holds it (design choice 7). Normalization would otherwise record a `duplicate-provider-id-skipped` problem for each repeat (`selectByKey` in `inventory/normalize.ts`). The Azure list of Resource Manager holds each id once, so the exact comparison is enough there. Where one identifier has a listing of a Storage_Type and a listing of another type, which would be a provider anomaly, the Storage_Resource is among the reported identifiers of `#assemble` and of `generateWorld` step 4. The classifier then drops the other listing, so the resource is still one entity at most (Property 9). The split lives in the Generic_Extension, because only that Extension knows the Storage_Types and the core may not name an Extension (Requirement 8, criterion 3; decisions item 22).

19. **The Left_Out_Check: one type in the contract and one builder in the backend (Requirement 10, criteria 10 to 12; decisions item 27).** The contract (`extension.ts`) gains:
    ```ts
    /** Whether a provider type is in the Cloud_Connection's list of types to leave out (generic-resources Req 10.11). */
    export type LeftOutCheck = (providerType: string) => boolean;
    ```
    `ProviderReadContext<Client>` and `SimulationInput` each gain `isLeftOut?: LeftOutCheck`, where absent means that nothing is left out. The field is optional, as `hideHosts?` is, so the about twenty test call sites that build a context or an input by hand (the reader and generator tests of `extension-network`, `extension-generic`, and the backend) need no change. The two producers in the backend always set it (design choice 20), and Property 12 checks the result through every Cloud_Adapter. The backend builds the check in one new file, `packages/backend/src/adapters/left-out-check.ts`:
    ```ts
    export function buildLeftOutCheck(excludedResourceTypes: readonly string[]): LeftOutCheck {
      const listed = new Set(excludedResourceTypes);
      return (providerType) => listed.has(providerType);
    }
    ```
    The comparison is exact: the same string, with regard to letter case, with no trimming and no patterns, as the header of `fallback-classifier.ts` states for hall-model Requirement 9, criterion 31. `classifyFallbackResources` replaces its own `new Set(input.excludedResourceTypes)` with `buildLeftOutCheck(input.excludedResourceTypes)`, so the fallback kind and the Storage_Resources use the same function and cannot disagree on a match (Requirement 10, criterion 12). The classifier's input keeps the field `excludedResourceTypes`, so its callers do not change. No hall-model criterion changes, and `@rackwalk/extension-generic` holds no copy of the rule. The Storage_Type comparison ignores case and the Left_Out_Check does not (decisions item 27): `EC2:Volume` is a Storage_Type, and only the entry `EC2:Volume` leaves it out.

20. **Where the Left_Out_Check is given (Requirement 10, criteria 4 and 10).**
    - `ProductionAdapter`: `retrieveInventory` and `readOne` each build `buildLeftOutCheck(this.#connection.excludedResourceTypes)` once per read and pass it to `#runReader`, which sets `isLeftOut` in the context of every reader it runs. `#runReader` runs the readers of both stages of the full read and the reader of a read on request, so both reads apply the check. Every reader receives the check, not only the Generic_Extension's, because the core names no Extension (Requirement 8, criterion 3), and the other readers ignore it. A read on request of a Storage_Resource finds the item's source under the category `entity` of the Generic Provider_Support, runs that reader again (design choice 14), and selects the entity in the `entity` case of `#select`. A left-out Storage_Resource is not among the reader's entities, so the read gives `not-found`.
    - `generateWorld` (`adapters/simulated/generate.ts`): builds `buildLeftOutCheck(context.excludedResourceTypes)` once and passes it as `isLeftOut` to every generator in step 3. Step 4 calls the classifier with the same list. The Simulated_Adapter's read on request reads the generated world, which holds no left-out Storage_Resource.

21. **The storage kinds in the declaration (Requirements 9 and 11, criteria 1 to 3 and 5; Requirement 1, criterion 6).** `GENERIC_DECLARATION` gains:
    - the entity kind `Storage_Resource` with the same `FIELDS` as `Generic_Resource` (`providerType`, displayed and searched; `tags`, searched) and the Health_Signal `status` (Requirement 9, criteria 1 to 4);
    - the Equipment_Kind `Storage_Equipment`: `entityKind: Storage_Resource`, `height: 1`, `rackKinds: [Storage_Rack]`, `appearanceId: "generic-storage-unit"`, no `rowPlacement`, which means `rows-without-availability-zone`, and `noDataOptOut: true` (Requirement 9, criterion 6; Requirement 11, criteria 1 and 5; Requirement 12, criterion 1);
    - the Rack_Kind `Storage_Rack`: `declaredSlotCount: 40`, `equipmentKinds: [Storage_Equipment]`, `position: "last"`, `overviewAppearanceId: "generic-storage-rack"` (Requirement 11, criteria 2 and 3; Requirement 12, criterion 1);
    - `Storage_Resource` in the `kinds` of the three existing default Health_Rules, whose ids, conditions, and results stay (Requirement 9, criterion 5). The rules keep their ids, so a configured Health_Rule or a record that names one keeps working. Three new rules with the same conditions would add nothing that a criterion asks for;
    - `Storage_Resource` in the `kinds` of the feature `generic-resources` (Requirement 1, criterion 6);
    - a second `simulation.faults` entry for `Storage_Resource` with the values of the Generic entry (Requirement 9, criterion 7).
    `fallbackKind` stays `Generic_Resource`, and `settings` stays empty (Requirement 1, criterion 5). The Storage_Slots_Per_Rack is no declared setting. It is the number of Rack_Slots in effect of the Rack_Kind, which the core already handles for every Rack_Kind other than Host_Rack and VM_Rack: the Backend_Configuration's `rackKindSlots: { "Storage_Rack": n }` (`schemas/backend-config.ts`, range-checked by `validate-declarations.ts`), the Layout_Definition's `options.rackKindSlots.Storage_Rack` (`layout-definition-file.ts`, `layout/options.ts`), and administration's export, which writes `rackKindSlots` for every such Rack_Kind (`administration-service.ts`). Neither needs a code change.

22. **The readers report both kinds, and the Console_Link covers both (Requirement 4, criteria 5 and 13; decisions item 31).** Each generic reader declares `kinds: [Generic_Resource, Storage_Resource]`. `coversFeature` (`adapters/provider-support.ts`) requires a Provider_Support's readers to report every kind of the feature. Without the second kind, the Production_Adapter would leave `generic-resources` out of its Capability_Set and report neither kind (hall-model Requirement 9, criterion 28). The reader calls `listResources()` once and makes no other request, so the Storage_Resources need no permission beyond the generic list (Requirement 4, criterion 10). `azureGenericConsoleLink` accepts `target.kind` `Generic_Resource` or `Storage_Resource` and builds the same portal address for both. `ProductionAdapter.consoleLink` finds the Provider_Support by the Extension of the target's kind, which is Generic for both kinds, so it needs no change. The AWS Provider_Support still builds no Console_Link.

23. **The incomplete-data records name both kinds in one record (Requirement 4, criteria 11 and 12).** The AWS reader keeps one `IncompleteRead` of kind `Generic_Resource` per Region and appends to the client's reason the clause that the Generic_Resources and the Storage_Resources of the Region may be incomplete. The Azure zones record keeps its kind and its absent Region and takes the new `AZURE_ZONES_UNAVAILABLE_PROBLEM` text. A second record of kind `Storage_Resource` was not chosen, because the criteria say "state in the record". Since `IncompleteRead.kind` holds one kind, the record's `itemKind` stays `Generic_Resource`. A refused list differs: the reader rejects, and `#classify` in the Production_Adapter makes one record per kind of the reader, so a refused list now gives two records, one for each kind. That is the core's existing rule (administration Requirement 2, criterion 25) and is correct, because both kinds are missing.

24. **Placement and re-placement with no change to the Layout_Mapper (Requirement 11, criteria 4, 6 to 8, and 11; decisions items 23, 28, and 29).**
    - Order: Generic_Rack, Network_Rack, and Storage_Rack all declare `last`, so `compareRackKinds` gives them the same rank and orders them by name in code-unit order: Generic_Rack, Network_Rack, Storage_Rack. `pendingItems` places items in that order, so the new Racks of one mapping stand in that order in each Row (Requirement 11, criterion 4). A Row of an existing Data_Hall gains new Racks only at its end.
    - Re-placement: where the Previous_Layout holds as Generic_Equipment the Equipment of an entity that is now a Storage_Resource, step 3 (`keepPlacements`) skips the placement, because the Equipment_Kinds differ and the Generic_Rack does not hold Storage_Equipment. Step 4 then places the Storage_Equipment as new. It takes the free run that comes first in the Middle_Out_Order in the first existing Storage_Rack of the entity's allowed Rows that has one. Otherwise a new Storage_Rack goes after the last Rack of the first allowed Row with room under Racks_Per_Row, and otherwise into a new Row (Requirement 11, criterion 6). Step 3 keeps every other placement, and step 1 keeps every Rack of the Previous_Layout in its Row and position, a Generic_Rack left without Equipment included, because a Rack without Equipment stays unless step 5 removes it, which happens only where a Layout_Definition lists Rows (Requirement 11, criteria 7 and 11; decisions item 23). A Generic_Resource added later takes a freed Rack_Slot in step 4 before any new Generic_Rack is made.
    - State_Sync: a full refresh in which a resource changes from Generic_Resource to Storage_Resource changes the item's kind. `sameStructure` in `sync/apply-event.ts` treats a changed kind as a structure change, and the Data_Hall is mapped again with its Previous_Layout.
    - Layout_Definitions: an entry that names Generic_Equipment for an entity that is now a Storage_Resource fails `checkLayoutEntries` (`entity.equipmentKind !== entry.equipmentKind` in `layout/layout-definition.ts`). The entry is recorded as unmatched (hall-model Requirement 3, criterion 16), and the entity is placed as if the entry were absent (Requirement 11, criterion 8).
    - The wording of hall-model Requirement 3, criteria 12 and 30 lacks the exception for a changed Equipment_Kind that `keepPlacements` already makes. That edit belongs to hall-model and is not made here (decisions item 28; Dependencies, item 11).

25. **The simulation splits by type and keeps its resources (Requirement 6, criteria 2 to 9; decisions item 33).** `simulation.ts` exports `generateGenericItems(input: SimulationInput, storageTypes: readonly string[] = STORAGE_TYPES): RawExtensionItems`, which builds the resources of design choice 13 unchanged and returns `splitStorage(resources, { storageTypes, isLeftOut: input.isLeftOut })`. `GENERIC_SIMULATION.generate` calls it with the default list. The Simulated_Adapter's provider types `disk` (`i mod 5 = 0`) and `storage bucket` (`i mod 5 = 3`) are Storage_Types, so 2 of every 5 generated resources are Storage_Resources. The identifiers `sim:generic:<Region>:<i>`, the names, the fields, and the statuses stay as they were, so a simulated resource keeps its key and a demo Data_Hall keeps its resources. The count names stay, so saved Cloud_Connections stay valid, and the generator still draws nothing from `input.random`. The generator applies `isLeftOut` only to the Storage_Resources. The classifier applies the list to the fallback resources in `generateWorld` step 4, as before. The Storage_Resource entry in the fault pool changes which item a fault slot draws for a given seed in a world with the Generic_Extension, because the fault weighting counts items by kind (design choice 6). Tests that pin a faulted Generic_Resource to a seed must be checked; the fixture-based tests do not load the Generic_Extension.

26. **The client mapping takes the Storage_Types from the contract (Requirement 10, criteria 5, 6, and 9; decisions items 21 and 26).** `NAMED_TYPES.storage` in `client/src/extensions/generic/resource-categories.ts` becomes `[...STORAGE_TYPES, "ec2:snapshot", "backup:backup-vault", "glacier:vaults", "Microsoft.Compute/snapshots", "Microsoft.RecoveryServices/vaults", "Microsoft.DataProtection/backupVaults"]`, with `STORAGE_TYPES` imported from `@rackwalk/contract`. The six other types stay in the storage category and stay Generic_Resources (decisions item 21), so the mapping holds 15 storage types, as today. `CATEGORY_BY_TYPE` throws at module load where one type is named in two categories. A Storage_Type that a later edit also names in another category therefore fails at load, and Property 17 fails as well. The header comment of the file changes to say that the Storage_Types come from the contract and the other provider types are restated.

27. **Plain storage appearances in the Generic client part (Requirement 12, criteria 1 to 3; decisions item 30).** `client/src/extensions/generic/appearances.ts` gains, beside the Generic entries:
    - `GENERIC_APPEARANCE_IDS.storageEquipment = "generic-storage-unit"` and `GENERIC_APPEARANCE_IDS.storageRack = "generic-storage-rack"`;
    - `GENERIC_STORAGE_MARKER: { pattern: "stacked-bar-band", weight: "bold", text: "STO", faces: BOTH_FACES }`, a new `MarkerPattern`. It is a band of three horizontal bars inside a thin outline, like a stack of drive shelves. It differs in shape from the VM_Marker's diagonal hatch, the Generic marker's dot grid, and the Switch and Virtual_Switch port rows. Its letters "STO" differ from "VM", "RES", "SW", and "VSW", and its bold weight sets it apart from the regular Generic marker. Host_Servers have no marker. So Storage_Equipment differs from every other Equipment appearance without colour, on both faces (Requirement 12, criterion 2);
    - `GENERIC_STORAGE_UNIT_APPEARANCE: { id: "generic-storage-unit", faceStyle: "generic", statusLed: true, label: { text: "Storage", field: "providerType", keep: "end", faces: ["front"] }, marker: GENERIC_STORAGE_MARKER }`, with no shape features and no shape variants. The face label draws the provider type, as on `generic-unit` (design choice 12). The `generic` face material without the badge feature draws the inner border only, so no Resource_Category_Icon appears; whether one does is left to hall-polish;
    - `GENERIC_STORAGE_RACK_OVERVIEW: { id: "generic-storage-rack", outline: "solid", pattern: "horizontal-lines" }`, with no `rackLook`, so the Rack takes the plain frame tint (`PLAIN_RACK_LOOK`) until hall-polish chooses one. The looks in use are Host_Rack solid/none, VM_Rack double/none, Generic_Rack dashed/dots, Network_Rack thick/cross-hatch, and the plain cell dotted/none, so solid/horizontal-lines is free and the registry's `same-overview-look` check accepts it (Requirement 12, criterion 3). The pattern `horizontal-lines` already exists in `OverviewPattern`, in `static-hall.ts`, and in `legend-model.ts`;
    - `GENERIC_CLIENT_PART` lists both Equipment appearances and both Overview_Map appearances.
    `three-appearances.ts` gains `createStackedBarBandMaterial`, drawn from the coverage of each pixel as the dot grid is, and `GENERIC_THREE_PART.markerPatterns` maps `stacked-bar-band` to it. `MarkerPattern` in `render-model/appearances.ts` gains `"stacked-bar-band"`, and `MARKER_WORDS` in `overlays/legend-model.ts`, a `Record` over the patterns, gains `"band of stacked bars"`. The Rack label, the Health_Summary, the Filter, the tooltip, the details, and search are kind-free: the Rack label's second line draws the Rack_Kind's name `Storage_Rack` as declared (`rackLabelLines` in `render-model/static-hall.ts`), `kindLabel` shows `Storage Equipment` in the Health_Summary and the Filter, and `selection/filter.ts` reads `providerType` and `tags` whatever the kind. They need no change (Requirement 12, criteria 4 to 7). The disk-shelf variant of `generic-unit` (`DISK_SHELF_TYPES`) names five Storage_Types only, so no Generic_Equipment item matches it any more. It stays until hall-polish moves it to `generic-storage-unit` (decisions item 30).

28. **Disabling removes both kinds (Requirement 8, criteria 1 and 2).** With the Generic_Extension disabled, the registry declares neither entity kind, no reader of the Generic_Extension runs, no generator of it runs, and the Layout_Mapper drops the Generic_Racks and the Storage_Racks of the Previous_Layout as Racks of undeclared Rack_Kinds, with each Row that held only such Racks (hall-model Requirement 9, criterion 19). Property 6 now covers both kinds.

29. **The check that no Compute or Network reader reads a Storage_Type (Requirement 10, criterion 14; decisions item 34).** The assumption is checked, not enforced. A test helper `providerTypeOfId` in `packages/backend/test/support/provider-type-of-id.ts` derives a provider type from an identifier. From an AWS ARN `arn:<partition>:<service>:<region>:<account>:<type>/<id>` it gives `<service>:<type>`. From an Azure resource id it gives `<namespace>/<type>` of its last `/providers/` part, with nested types joined by `/`. For any other text it gives none. Property 18 runs:
    - the Compute readers `readAwsVms` and `readAzureVms` and the Network readers of `@rackwalk/extension-network` against recording fake clients. The generated data of the fakes holds instances, virtual machines, interfaces, and networks, and the resource lists of the fakes hold resources of every Storage_Type. The property asserts that no reported entity, Component, or Link has an identifier that `providerTypeOfId` maps to a Storage_Type or that equals the id of a listed storage resource, and that no reader calls `listResources`;
    - the Compute part of `generateWorld` and `NETWORK_SIMULATION.generate` over generated inputs. The property asserts that neither reports a fallback resource, an item whose `fields.providerType` is a Storage_Type, or an identifier with the prefix `sim:generic:`.
    A new Extension that reads resources by provider type has to be added to this property (decisions item 34). Removing duplicates across kinds in the core would close the gap for every Extension; it is out of scope.

30. **The generic scale counts both kinds together (Requirement 7; decisions item 32).** A Data_Hall within the generic scale holds at most 20,000 Generic_Resources and Storage_Resources together, so at most 20,000 Generic and Storage Equipment items, below the 20,500 Extension Equipment items of the hall-model scale target. The Data_Hall of Requirement 6, criterion 6 holds 302 Generic_Racks and 200 Storage_Racks, 502 in all, as many Racks as before the amendment. The `generic` bench profile (design choice 16, amended above) checks the two kinds and their Racks apart. Its rounds change both kinds, so the State_Sync budgets are measured with Storage_Resources in the updates. The measurement that decisions items 9 and 15 ask for is still owed.

## Components and Interfaces

### The Extension_Declaration (`@rackwalk/extension-generic/src/declaration.ts`)

The declaration is data, with no functions, so the registry validates it and tests can generate variations of it. The module exports `GENERIC_EXTENSION_NAME = "Generic"`, `GENERIC_FEATURE = "generic-resources"` (spelled like `virtual-machines` in `COMPUTE_FEATURES`), and `GENERIC_KINDS = { resource: "Generic_Resource", equipment: "Generic_Equipment", rack: "Generic_Rack" }`. It states, in the shapes of `@rackwalk/contract`, the items below. Since the storage amendment, `GENERIC_KINDS` also holds `storageResource: "Storage_Resource"`, `storageEquipment: "Storage_Equipment"`, and `storageRack: "Storage_Rack"`, and each list below gains the storage entry that "The storage kinds" states (design choice 21). The bullets give the Generic entries.

- `name: "Generic"`, `enabledByDefault: true` (Requirement 1, criteria 1 and 2).
- The `entityKinds` entry `Generic_Resource`, with the Health_Signal `status` (`valueType: "string"`, the contract's `STATUS_SIGNAL`) and the fields of design choice 5: `providerType` (label "Provider type", `string`, `forDisplay: true`, `searchField: true`) and `tags` (label "Tags", `string-list`, `searchField: true`) (Requirement 2, criterion 6; Requirement 3, criterion 1; Requirement 5, criteria 4 and 5).
- The `equipmentKinds` entry `Generic_Equipment`: `entityKind: Generic_Resource`, `height: 1`, `rackKinds: [Generic_Rack]`, `appearanceId: "generic-unit"`, no `rowPlacement` (the default `rows-without-availability-zone`), and `noDataOptOut: true` (Requirement 2, criteria 1, 2, and 5; Requirement 3, criterion 5; Requirement 5, criterion 1).
- The `rackKinds` entry `Generic_Rack`: `declaredSlotCount: 40`, `equipmentKinds: [Generic_Equipment]`, `position: "last"`, `overviewAppearanceId: "generic-rack"` (Requirement 2, criteria 3 and 4; Requirement 5, criterion 1). The declared 40 is the default of Generic_Slots_Per_Rack; a Layout_Definition or the Backend_Configuration's `rackKindSlots: { "Generic_Rack": n }` overrides it (hall-model Requirement 3, criteria 22 and 29).
- Empty `componentKinds`, `linkKinds`, `associationKinds`, `operations`, `settings`, and `topologyEntries`, and no `viewLayer` (Requirement 1, criterion 5).
- `healthRules`, evaluated after any configured rule, in this order (Requirement 3, criteria 2 to 4): `generic-status-fault` (condition `statusFault`, Critical), `generic-status-warning` (`statusWarning`, Degraded), `generic-status-ok` (`statusOk`, Healthy), each with `kinds: [Generic_Resource, Storage_Resource]` since the storage amendment (Requirement 9, criterion 5; design choice 21).
- `capabilityFeatures`: one `FeatureDecl`, id `generic-resources`, `kinds: [Generic_Resource, Storage_Resource]`, no operations (Requirement 1, criteria 3 and 6).
- `fallbackKind: Generic_Resource` (Requirement 1, criterion 4).
- `simulation`: the counts and the fault of Requirement 6 (below).

### The Health_Rule conditions (`src/health.ts`)

Three condition functions, named by the declaration's `healthRules`, read the item's own `status` Health_Signal, as the Compute_Extension's conditions do:

```ts
const CONDITIONS = {
  statusFault: ({ own }) => own[STATUS_SIGNAL] === "fault",
  statusWarning: ({ own }) => own[STATUS_SIGNAL] === "warning",
  statusOk: ({ own }) => own[STATUS_SIGNAL] === "ok",
} satisfies Record<string, HealthCondition>;
```

A Generic_Resource that reports no `status`, or a value that none of the three matches, matches no default rule, so the Health_Aggregator assigns it Unknown (hall-model Requirement 4, criteria 9 and 10). The opt-out of the Equipment_Kind then keeps a Generic_Equipment item without input Health_Signal out of its Rack's Health_State (Requirement 3, criterion 5).

### The simulation definition (`src/simulation.ts`)

The declaration's `simulation.counts` declares three counts (Requirement 6, criterion 1):

| Count name | Default | Range |
|---|---|---|
| `resourcesPerAvailabilityZone` | 20 | 0 to 10,000 |
| `resourcesPerDataHallWithoutZone` | 10 | 0 to 10,000 |
| `percentWithoutStatus` | 0 | 0 to 100 |

The declaration's `simulation.faults` declares one fault for `Generic_Resource`: `degraded: { status: "warning" }`, `critical: { status: "fault" }` (Requirement 6, criterion 5; design choice 6). Since the storage amendment it declares a second fault with the same values for `Storage_Resource` (Requirement 9, criterion 7).

The generator (`SimulationGenerator.generate`) receives `{ compute, counts, random, isLeftOut }` and builds its resources by the rules of design choice 13. Since the storage amendment it passes them through `splitStorage` (design choice 18) and returns `{ fallbackResources, entities }`: the Storage_Resources as entities and every other resource as a fallback resource (design choice 25). `operationChanges` is empty. The Simulated_Adapter needs no Provider_Support; it uses this generator, passes the fallback resources through the classifier with the Cloud_Connection's excluded types (`generateWorld`, step 4), and reports both kinds only where its Capability_Set includes `generic-resources`, which it does because the declaration has a simulation definition (`adapters/simulated/capabilities.ts`).

### The Provider_Supports (`src/provider/aws.ts`, `src/provider/azure.ts`)

Each holds one `ProviderKindReader`, with `kinds: [Generic_Resource, Storage_Resource]` since the storage amendment (design choice 22). The reader calls the client's `listResources()` and maps each `ProviderResource` to a `RawFallbackResource` by the Requirement 4 table. It then passes the mapped list through `splitStorage` with the `isLeftOut` of its context, which turns each listing of a Storage_Type into a Storage_Resource entity with the same values (design choice 18). Both set the top-level `providerType`, which `classifyFallbackResources` matches against the Cloud_Connection's `excludedResourceTypes`, and the field `providerType` from the same value, so the drawn label and the excluded-type check agree (decisions item 5).

Mapping, by the table:

- **Identifier** `= record.id` (AWS Amazon Resource Name, Azure resource id as Resource Manager lists it).
- **Provider type** `= record.providerType`.
- **Name**: Azure uses `record.name`, or the last segment of the id after its final `/` where the name is absent. AWS uses the value of the `Name` tag where it is non-empty, otherwise the last part of the ARN after its final `/` or `:`, or the whole ARN where that part is empty.
- **Tags**: the `"name=value"` entries of `record.tags`, in name order (design choice 5).
- **Region**: `record.region`, or `global` where it is absent or empty; a Region given as `global` stays `global` (Requirement 4, criterion 4).
- **Availability_Zone**: AWS always `"none"`. Azure: the zone where `record.zones` holds exactly one, otherwise `zoneOrRegion(region, undefined)`, the Availability_Zone named after the Region, as for a VM without a zone (Requirement 4, criterion 3; decisions item 12; design choice 11). Where `zonesUnavailable` is true, the reader ignores any zones and places every resource in the Availability_Zone named after its Region (Requirement 4, criterion 7).
- **Status**: neither provider reports one, so the resource has no Health_Signal and is Unknown (Requirement 3; Requirement 4 table).

The AWS reader turns each `incompleteRegions` entry into an `IncompleteRead { kind: Generic_Resource, region, problem }` in `RawExtensionItems.incompleteReads` (design choice 4; Requirement 4, criterion 6). The problem texts name the Region and the reason without any credential value. `AwsClient` gives the reason, for example "The account has no AWS Resource Explorer index in eu-west-1, so the list of its resources may be incomplete" (the code's wording, `listResources` in `aws/client.ts`). Since the storage amendment, the reader appends the kinds: "; the Generic_Resources and the Storage_Resources of eu-west-1 may be incomplete" (Requirement 4, criteria 6 and 11; design choice 23). The Azure reader reports one record without a Region where `listResources()` gives `zonesUnavailable: true`, and none otherwise (design choices 4 and 9; Requirement 4, criterion 7). Its problem text names the service and the error code and no provider message. Since the storage amendment, `AZURE_ZONES_UNAVAILABLE_PROBLEM` reads: "Azure Resource Graph refused the query for the zones of the resources (AuthorizationFailed), so every Generic_Resource and every Storage_Resource stands in the Availability_Zone named after its Region and the Availability_Zones of the Generic_Resources and the Storage_Resources may be wrong" (Requirement 4, criteria 7 and 12; design choice 23). It differs from the text of a refused Resource Manager list ("Azure Resource Manager refused the read for lack of permission (AuthorizationFailed)", `classifyAzureError`). Each Provider_Support covers `generic-resources`, because its reader reports `Generic_Resource` and `Storage_Resource`, the feature's two kinds (`coversFeature` in `adapters/provider-support.ts`; Requirement 4, criteria 1 and 5; design choice 22).

### The backend provider clients

**AWS** (`adapters/aws/client.ts`). `AwsClient.listResources()` reads as design choice 7 states and classifies errors as design choice 8 states. It returns `{ resources: ProviderResource[], incompleteRegions: { region: string; problem: string }[] }`, the Regions sorted. The mock SDK of `test/support/mock-aws-client.ts` gains a fake Resource Explorer client that serves indexes and resources per Region, pages with `NextToken`, and refuses chosen requests with `AccessDeniedException` or `UnauthorizedException`. Its default serves an index in every served Region and lists the served instances under `ec2:instance`, so existing tests see no Generic_Resource (the classifier drops the listings of reported VMs) and no incomplete-data record.

**Azure** (`adapters/azure/client.ts`). `AzureClient.listResources()` reads as design choice 9 states. It maps each `GenericResourceExpanded` to a `ProviderResource`: `id`, `providerType = type`, `region = location`, `zones` from the Resource Graph map, `name`, and `tags = tags ?? {}`. It skips an entry without `id` or `type`. It returns `{ resources, zonesUnavailable }`, with `zonesUnavailable: true` and no zones on any resource where Resource Graph refuses the query (design choice 9). Resource Manager errors go through `classifyAzureError` as today (`AuthorizationFailed` a refused read, 401 an authentication error, 429 a rate-limit response), and so do Resource Graph errors, of which only the refused read is turned into `zonesUnavailable`. The fake `AzureApis` of the tests gain `resources.list` and `resourceGraph.resources`; their default lists the served virtual machines under `Microsoft.Compute/virtualMachines` with the resource group segment in another casing, which design choice 10 drops, and Resource Graph answers with no rows, so no resource has a zone and no record is made. A test can make the fake Resource Graph refuse the query.

### The Production_Adapter changes (`adapters/production-adapter.ts`)

- `#runStage`: for a reader whose outcome is `ok`, appends its `items.incompleteReads` by the rule of design choice 4.
- `#assemble`: records the first source of each candidate's provider identifier while it collects the candidates, and looks each kept resource's source up there (design choice 15). It passes `caseInsensitiveProviderIds: input.providerIdComparison === "case-insensitive"` to `classifyFallbackResources` (design choice 10).
- `readOne` of a fallback resource is unchanged (design choice 14).
- `zoneOrRegion` is imported from the contract (design choice 11).

The AWS registration is unchanged; the Azure registration passes `providerIdComparison: "case-insensitive"`. The generic reader receives the same `AwsClient` or `AzureClient` as every other reader.

### The client appearances (`@rackwalk/client/src/extensions/generic/`)

`appearances.ts` exports `GENERIC_CLIENT_PART`, the `ClientExtensionPart` for the Extension "Generic", with the `generic-unit` Equipment appearance and the `generic-rack` Overview_Map appearance of design choice 12. `bootstrap.ts` registers it after `COMPUTE_CLIENT_PART` in `buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART])`. `three-appearances.ts` exports `GENERIC_THREE_PART` with the `generic` face material and the `dot-grid-band` marker material, and `bootstrap-three.ts` lists it after `COMPUTE_THREE_PART` in `threeParts`. The field-label resolution of design choice 12 lives in `render-model/equipment-instances.ts` and serves every appearance with a `field` label.

### Adding the module to the build

`backend/src/extensions/modules.ts` lists the generic module after the Compute_Extension:

```ts
export const EXTENSION_MODULES: readonly ExtensionModule[] = [computeExtension, genericExtension];
```

The registry then loads it, gates its kind behind `generic-resources`, and enables it unless the Backend_Configuration disables it (Requirement 1, criterion 2; hall-model Requirement 9, criteria 1 and 33). The default module list now holds a fallback kind, so a test that passes `EXTENSION_MODULES` together with the fixture Extension would abort startup (hall-model Requirement 9, criterion 30); tests that add the fixture Extension pass their own list, as the bench and the registry tests do today.

### Package setup

- `packages/extension-generic/package.json`: `"name": "@rackwalk/extension-generic"`, `"version": "0.0.0"`, `"private": true`, `"type": "module"`, `main`, `types`, `exports`, and `files` as in `@rackwalk/contract` (pointing at `dist/index.js` and `dist/index.d.ts`), scripts `build: "tsc -b"`, `typecheck: "tsc --noEmit -p tsconfig.typecheck.json"`, `test: "vitest run"`, `dependencies: { "@rackwalk/contract": "*" }`, and `devDependencies` `typescript`, `vitest`, and `fast-check` at the ranges the other packages use (`^7.0.2`, `^4.1.12`, `^4.11.0`). No `pure-rand`: the generator draws no random number (design choice 13), and the tests' random source is a stub.
- `packages/extension-generic/tsconfig.json`: extends `../../tsconfig.base.json` (which sets `composite`), `rootDir: "src"`, `outDir: "dist"`, `tsBuildInfoFile: "dist/tsconfig.tsbuildinfo"`, `include: ["src"]`, `exclude: ["src/**/*.test.ts"]`, `references: [{ "path": "../contract" }]`.
- `packages/extension-generic/tsconfig.typecheck.json`: extends the base with `composite: false` and `noEmit: true`, `include: ["src", "test"]`.
- Root `tsconfig.json`: a reference to `./packages/extension-generic`. `packages/backend/tsconfig.json`: a reference to `../extension-generic`.
- `packages/backend/package.json`: `"@rackwalk/extension-generic": "*"` and the three SDKs of design choice 2 in `dependencies`. `npm install` updates `package-lock.json`, which is committed.
- No change to `vitest.config.ts`, which makes every directory under `packages/` with a `package.json` a project, or to `biome.json`, whose `noUndeclaredDependencies` globs already cover `**/*.test.ts` and `**/test/**`.

### The storage kinds (storage amendment)

The parts below implement Requirements 9 to 12 by design choices 17 to 30. No new package and no new dependency is needed: `@rackwalk/extension-generic` and `@rackwalk/client` already depend on `@rackwalk/contract`, which holds the list.

| Part | File | Change | Design choice |
|---|---|---|---|
| Storage_Types | `contract/src/storage-types.ts` (new), `contract/src/index.ts` | `STORAGE_TYPES`, `isStorageType` | 17 |
| Left_Out_Check type | `contract/src/extension.ts` | `LeftOutCheck`; `isLeftOut?` on `ProviderReadContext` and `SimulationInput` | 19 |
| Declaration | `extension-generic/src/declaration.ts` | `GENERIC_KINDS.storageResource`, `.storageEquipment`, `.storageRack`; the entity kind, Equipment_Kind, and Rack_Kind; both kinds in the Health_Rules and the feature; the second fault | 21 |
| Split | `extension-generic/src/storage.ts` (new) | `splitStorage` | 18 |
| Provider_Supports | `extension-generic/src/provider/aws.ts`, `azure.ts` | reader `kinds` of both; `splitStorage(mapped, { isLeftOut })`; record texts; `azureGenericConsoleLink` for both kinds | 22, 23 |
| Simulation | `extension-generic/src/simulation.ts` | `generateGenericItems`; `generate` returns `entities` and `fallbackResources` | 25 |
| Export list | `extension-generic/src/index.ts` | exports `splitStorage`, `generateGenericItems`, and the new kind constants | 18, 25 |
| Builder | `backend/src/adapters/left-out-check.ts` (new); `fallback-classifier.ts` | `buildLeftOutCheck`; the classifier uses it | 19 |
| Production_Adapter | `backend/src/adapters/production-adapter.ts` | `retrieveInventory` and `readOne` build the check; `#runReader` passes `isLeftOut` | 20 |
| Simulated_Adapter | `backend/src/adapters/simulated/generate.ts` | step 3 passes `isLeftOut` to every generator | 20 |
| Layout_Mapper, State_Sync, normalization | none | the existing rules place, re-place, and keep the storage kinds | 24 |
| Client part | `client/src/extensions/generic/appearances.ts`, `three-appearances.ts`, `resource-categories.ts`; `client/src/render-model/appearances.ts`; `client/src/overlays/legend-model.ts` | `generic-storage-unit`, `generic-storage-rack`, `stacked-bar-band`, its material and Legend words; storage category from `STORAGE_TYPES` | 26, 27 |
| Bench | `backend/bench/support/scale-hall.ts`, `bench/hall-data.perf.ts` | the `generic` profile counts both kinds | 16, 30 |

The generic reader of AWS after the amendment, as a sketch:

```ts
async read({ client, isLeftOut }) {
  const { resources, incompleteRegions } = await client.listResources();
  const { entities, fallbackResources } = splitStorage(resources.map(toFallbackResource), {
    ...(isLeftOut !== undefined ? { isLeftOut } : {}),
  });
  const incompleteReads = incompleteRegions.map(({ region, problem }) => ({
    kind: GENERIC_KINDS.resource,
    region,
    problem: `${problem}; the Generic_Resources and the Storage_Resources of ${region} may be incomplete`,
  }));
  return { entities, fallbackResources, ...(incompleteReads.length > 0 ? { incompleteReads } : {}) };
}
```

The Azure reader has the same shape, with `toFallbackResource(record, zonesUnavailable)` and the one zones record of design choice 23.

## Data Models

A Generic_Resource is an ordinary `Entity` of the fallback kind, with `kind: Generic_Resource`, the `status` Health_Signal where reported, and `fields` holding `providerType` and `tags`. hall-model's normalization turns a `RawFallbackResource` into such an `Entity` and copies its `fields`. The data this spec introduces:

```ts
// @rackwalk/contract (design choice 3)
interface ProviderResource {
  id: ProviderId;                  // ARN (AWS) or resource id (Azure)
  providerType: string;            // ec2:volume (AWS) or Microsoft.Compute/disks (Azure)
  region?: string;                 // absent or empty => the Region "global"
  zones?: string[];                // Azure zones from Resource Graph; AWS none
  name?: string;                   // Azure resource name; AWS absent
  tags: Record<string, string>;
}
interface AwsResourceReadClient {
  listResources(): Promise<{
    resources: ProviderResource[];
    incompleteRegions: { region: string; problem: string }[];   // Req 4.6
  }>;
}
interface AzureResourceReadClient {
  listResources(): Promise<{
    resources: ProviderResource[];   // the list is never incomplete
    zonesUnavailable: boolean;       // Resource Graph refused the zones query: no resource has zones (Req 4.7)
  }>;
}

// @rackwalk/contract (design choice 4): one field added
interface RawExtensionItems {
  entities?: RawEntity[]; components?: RawComponent[]; links?: RawLink[];
  fallbackResources?: RawFallbackResource[]; computeRelationships?: RawComputeRelationships[];
  incompleteReads?: IncompleteRead[];   // a partial list that does not fail the read
}

// @rackwalk/contract (design choice 11): moved from the backend, unchanged
function zoneOrRegion(regionName: string, zone: string | null | undefined): string;

// backend (design choice 10)
interface FallbackClassifierInput {
  resources: readonly RawFallbackResource[];
  reportedProviderIds: Iterable<ProviderId>;
  excludedResourceTypes: readonly string[];
  caseInsensitiveProviderIds?: boolean;   // new; absent means exact
}

// client (design choice 12)
interface FaceLabel {
  text: string;                    // drawn where the field has no usable value
  field?: string;                  // new: a field of the represented entity
  maxLength?: number;              // new: default 24 code points
  keep?: "start" | "end";          // new: default "start"
  faces: readonly PanelFace[];
}
type MarkerPattern = "diagonal-hatch-band" | "dot-grid-band";
```

The `RawFallbackResource` that a reader or the generator produces for a Generic_Resource carries its `providerId`, `providerType`, `name`, `region`, and `availabilityZone` (`"none"` or a zone), `fields` of exactly `{ providerType: string, tags: string[] }`, and `healthSignals` that are either `[{ name: "status", value: "ok" | "warning" | "fault" }]` or empty. The Generic_Slots_Per_Rack is the Rack_Kind's slot count in effect (hall-model `rackKindSlots`): the Layout_Definition's value, else the Backend_Configuration's `rackKindSlots.Generic_Rack`, else the declared 40.

The storage amendment adds the following data:

```ts
// @rackwalk/contract, storage-types.ts (design choice 17)
const STORAGE_TYPES: readonly [
  "s3:bucket", "ec2:volume", "elasticfilesystem:file-system", "fsx:file-system",
  "Microsoft.Storage/storageAccounts", "Microsoft.Compute/disks", "Microsoft.NetApp/netAppAccounts",
  "disk", "storage bucket",
];
function isStorageType(providerType: string, storageTypes?: readonly string[]): boolean; // case-insensitive

// @rackwalk/contract, extension.ts (design choice 19)
type LeftOutCheck = (providerType: string) => boolean;      // exact, case-sensitive
interface ProviderReadContext<Client> {
  client: Client;
  compute: ComputeItems;
  isLeftOut?: LeftOutCheck;                                  // new; absent: nothing is left out
}
interface SimulationInput {
  compute: ComputeItems;
  counts: Readonly<Record<string, number>>;
  random: RandomSource;
  hideHosts?: boolean;
  isLeftOut?: LeftOutCheck;                                  // new; absent: nothing is left out
}

// @rackwalk/extension-generic, storage.ts (design choice 18)
function splitStorage(
  resources: readonly RawFallbackResource[],
  options?: { storageTypes?: readonly string[]; isLeftOut?: LeftOutCheck },
): { entities: RawEntity[]; fallbackResources: RawFallbackResource[] };

// backend, adapters/left-out-check.ts (design choice 19)
function buildLeftOutCheck(excludedResourceTypes: readonly string[]): LeftOutCheck;

// client, render-model/appearances.ts (design choice 27)
type MarkerPattern =
  | "diagonal-hatch-band" | "dot-grid-band" | "port-row-band" | "dashed-port-row-band"
  | "stacked-bar-band";                                      // new
```

A Storage_Resource is an ordinary `Entity` of the kind `Storage_Resource`. Its `RawEntity` carries the `providerId`, `name`, `region`, and `availabilityZone` (`"none"` or a zone) of the listing it came from, `fields` of exactly `{ providerType: string, tags: string[] }`, and `healthSignals` that are either `[{ name: "status", value: "ok" | "warning" | "fault" }]` or empty. It carries no `groupEntities` and no `pairAssociations`. Its key is `entityKey(connectionId, providerId)`, which holds no kind (hall-model Requirement 2, criterion 7), so it equals the key of the same resource as a Generic_Resource (Requirement 10, criterion 8). The Storage_Slots_Per_Rack is the slot count in effect of `Storage_Rack`: the Layout_Definition's `options.rackKindSlots.Storage_Rack`, else the Backend_Configuration's `rackKindSlots.Storage_Rack`, else the declared 40.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The Generic_Extension's own code is pure: the Health_Rule conditions, the simulation generator, and the provider mapping. These properties test that code and the declaration where it drives behaviour that varies with input. Declaration contents, the Capability_Set wiring, the appearances, the client reads, and the timing budgets are covered by the example, integration, and benchmark tests of the Testing Strategy. The fallback-kind partition (Requirement 4, criterion 2) is hall-model's Property 31, tested on the classifier with the fixture Extension's fallback kind; the classifier is the same for every fallback kind. Determinism of the simulated data (hall-model Requirement 1, criterion 6) is hall-model's Property 1; the Generic generator draws no random number (design choice 13), so it cannot break it.

From the prework: the health criteria 3.1 to 3.4 and 3.6 form one totality property, and the opt-out (3.5) is a second, distinct property; the generator criteria 6.2, 6.3, 6.4, and 6.6 form one property; the invariant 6.7 stays its own, because it runs the whole Simulated_Adapter world and the Health_Aggregator, which Property 4 does not; the pluggability criteria 8.1 and 8.2 form one model-based property; and the provider mapping 4.3, 4.4, and the reader's part of 4.7 (the Region-named zone and the record) are one property over both readers.

### Property 1: Generic_Resource health is total over the status

*For all* Generic_Resources and all values of the `status` Health_Signal (`ok`, `warning`, `fault`, any other value, or none), with no configured Health_Rule for the Generic_Resource kind, the Health_Aggregator assigns the Generic_Resource exactly one Health_State: Critical for `fault`, Degraded for `warning`, Healthy for `ok`, and Unknown where the Generic_Resource reports no `status` or a value that no default rule matches.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.6**

### Property 2: A Generic_Resource without a status does not count toward its Rack

*For all* Inventories containing Generic_Resources, every Generic_Equipment item whose Generic_Resource reports no Health_Signal shows Unknown, and the Health_State of each Generic_Rack equals the most severe Health_State, by Severity_Order, among its Generic_Equipment items whose Generic_Resource reports a status, or Healthy where it holds none.

**Validates: Requirements 3.5**

### Property 3: The provider mapping follows the Requirement 4 table

*For all* `ProviderResource` records, including records whose type is a Storage_Type in any letter case, the AWS reader and the Azure reader each map a record to one item: a `RawEntity` of kind Storage_Resource where the record's type is a Storage_Type, and a `RawFallbackResource` otherwise, with the values that follow either way. The item's identifier is the record's id; whose provider type and `providerType` field are the record's type; whose Region is the record's Region, or `global` where the record has none or an empty one; whose Availability_Zone is `none` for AWS and, for Azure, the single zone where the record has exactly one and `zonesUnavailable` is false, and the Region name otherwise; whose name is the Azure resource name (or the id's last segment without one) or, for AWS, the non-empty `Name` tag value or the ARN's last part; whose `tags` field holds the record's tags as `name=value` entries in name order; and which reports no Health_Signal. For all `incompleteRegions` lists, the AWS reader reports exactly one `IncompleteRead` of kind Generic_Resource per listed Region, with that Region. For both values of `zonesUnavailable`, the Azure reader reports every record of the list, and reports exactly one `IncompleteRead` of kind Generic_Resource without a Region where `zonesUnavailable` is true and none where it is false. The fake client counts one `listResources()` call per read and no other call.

**Validates: Requirements 4.3, 4.4, 4.7, 4.8, 4.9, 4.10, 4.12**

### Property 4: The simulation generates the configured resources

*For all* counts within their ranges and all `compute` inputs of Regions and Availability_Zones, the generator produces, in each Data_Hall, exactly `resourcesPerAvailabilityZone` generated resources for each Availability_Zone and exactly `resourcesPerDataHallWithoutZone` generated resources with no single Availability_Zone, where the generated resources are its fallback resources and its Storage_Resource entities together, in the order of design choice 13; resource `i` of a Data_Hall has the provider type `PROVIDER_TYPES[i mod 5]`; resource `i` reports no status exactly where `floor((i + 1) × p / 100) > floor(i × p / 100)` for `p = percentWithoutStatus`, so exactly `floor(n × p / 100)` of the Data_Hall's `n` resources report none, and every other resource reports `status: ok`; and the generator draws no number from its random source.

**Validates: Requirements 6.2, 6.3, 6.4, 6.6**

### Property 5: Generated resources are Healthy without faults or missing statuses

*For all* Simulated_Adapter settings within their ranges with a Fault_Rate of 0 and `percentWithoutStatus` of 0, and all random seeds, with no configured Health_Rule for the Generic_Resource and Storage_Resource kinds, the Health_Aggregator assigns Healthy to every Generic_Resource and every Storage_Resource of the generated world.

**Validates: Requirements 6.7**

### Property 6: Disabling the Generic_Extension removes exactly its resources

*For all* data that Cloud_Adapters report, Layout_Definitions, and Previous_Layouts, the Layout computed with the Generic_Extension disabled equals the Layout computed with it enabled, used as the Previous_Layout, after removing the Generic_Equipment and the Storage_Equipment, the Generic_Racks and the Storage_Racks, and every Row that held only Generic_Racks and Storage_Racks; and with the Generic_Extension disabled no normalized Inventory contains a Generic_Resource or a Storage_Resource.

**Validates: Requirements 8.1, 8.2**

### Storage amendment properties

From the prework of the amendment: the Storage health criteria 9.4, 9.5, and 9.8 form one model-based property, and the storage opt-out (9.6) is a second one, as for the Generic kinds. The provider criteria 4.8 to 4.10 and 4.12 join Property 3, and the generator criteria 6.2 to 6.4 and 6.7 join Properties 4 and 5. The criteria 10.2, 10.3, and 10.7, with 4.8 at the classification level, form one partition property. 10.4, 10.10, and 10.13 form one property over the Cloud_Adapters, and 10.11 and 10.12 one agreement property. 10.5, 10.6, and 10.9 form one client property. The placement criteria 11.6, 11.7, and 11.11 form one re-placement property, 11.9 is the containment invariant, and 11.10 is the model-based property for an empty list. 6.8 and 6.9 form one model-based property of the simulation, 4.13 is a property of the Console_Link builder, and 10.8 and 10.14 are invariants of their own. The remaining criteria are declaration data, wiring, visuals, or budgets, and the Testing Strategy covers them by examples, integration tests, and benchmarks.

### Property 7: Storage_Resource health mirrors Generic_Resource health

*For all* Storage_Resources and all values of the `status` Health_Signal (`ok`, `warning`, `fault`, any other value, or none), with no configured Health_Rule for the Storage_Resource and Generic_Resource kinds, the Health_Aggregator assigns the Storage_Resource the Health_State that it assigns to a Generic_Resource with the same status, and Unknown where the Storage_Resource reports no status.

**Validates: Requirements 9.4, 9.5, 9.8**

### Property 8: A Storage_Resource without a status does not count toward its Storage_Rack

*For all* Inventories containing Storage_Resources, every Storage_Equipment item whose Storage_Resource reports no Health_Signal shows Unknown, and the Health_State of each Storage_Rack equals the most severe Health_State, by Severity_Order, among its Storage_Equipment items whose Storage_Resource reports a status, or Healthy where it holds none.

**Validates: Requirements 9.6**

### Property 9: Each listed resource is at most one entity, of the kind that its type gives

*For all* lists of `RawFallbackResource` listings (with repeated identifiers, types in any letter case, and Storage_Types among them), all lists of Storage_Types, all lists of types to leave out, and all sets of provider identifiers reported as something else that hold no identifier of a listing of a Storage_Type, `splitStorage` with the list of Storage_Types and `buildLeftOutCheck` of the list, followed by `classifyFallbackResources` with the reported identifiers, the split's Storage_Resource identifiers, and the list, gives each provider identifier at most one entity. That entity is a Storage_Resource exactly when the listing's type is a Storage_Type by the case-insensitive comparison and is not left out by the exact comparison. It is a Generic_Resource exactly when the type is no Storage_Type, is not left out, and the identifier is not reported as something else.

**Validates: Requirements 4.2, 4.8, 10.2, 10.3, 10.7**

### Property 10: A resource keeps its key when it becomes a Storage_Resource

*For all* Cloud_Connections and all listed resources, the key that normalization gives the resource reported as a Storage_Resource equals the key that it gives the same resource reported as a Generic_Resource.

**Validates: Requirements 10.8**

### Property 11: The Left_Out_Check agrees with the fallback-kind classifier

*For all* lists of types to leave out and all provider types, including entries and types that differ only in letter case or in surrounding white space, `buildLeftOutCheck(list)(type)` is true exactly when `classifyFallbackResources` with that list, no reported identifier, and one resource of that type gives no entity, and exactly when the type equals an entry of the list.

**Validates: Requirements 10.11, 10.12**

### Property 12: No Cloud_Adapter reports a Storage_Resource of a left-out type

*For all* lists of types to leave out and all provider data, for the Simulated_Adapter and for the AWS and Azure Production_Adapters with mock clients, in the full read of the Inventory and in the read on request of each listed resource, no Storage_Resource that the Cloud_Adapter reports has a provider type that the Left_Out_Check of the Cloud_Connection marks as left out, and a read on request of a left-out storage resource gives `not-found`.

**Validates: Requirements 10.4, 10.10, 10.13**

### Property 13: The simulation splits by the list and keeps every other value

*For all* Simulated_Adapter settings within the allowed ranges, all random seeds, all lists of Storage_Types, including the empty list, and all lists of types to leave out, including the empty list, the world that `generateWorld` builds with `generateGenericItems` under that list reports each generated resource that it reports with the identifier, the name, the provider type, the fields, and the Health_Signals that the same resource has with both lists empty. It reports as Storage_Resources exactly the generated resources whose type is in the list of Storage_Types and is not left out, and it reports no generated resource whose type is left out.

**Validates: Requirements 6.8, 6.9**

### Property 14: Storage Equipment stands only in Storage_Racks

*For all* Inventories, Layout_Definitions, and Previous_Layouts, including Previous_Layouts that hold as Generic_Equipment in Generic_Racks the Equipment of entities that the Inventory holds as Storage_Resources, the Equipment of every Storage_Resource stands in a Storage_Rack, and every Equipment item in a Storage_Rack is the Storage_Equipment of a Storage_Resource.

**Validates: Requirements 11.1, 11.2, 11.9**

### Property 15: Without Storage_Resources the Layout is the Layout of today

*For all* Inventories that hold no Storage_Resource, and all Layout_Definitions and Previous_Layouts that hold no Storage_Rack and no Storage_Equipment, `mapLayout` with the Generic_Extension's declaration equals `mapLayout` with a variant of that declaration that declares no Storage_Resource, no Storage_Equipment, and no Storage_Rack.

**Validates: Requirements 11.10**

### Property 16: Re-placing former Generic_Equipment moves nothing else

*For all* Inventories, Layout_Definitions, and Previous_Layouts in which the Previous_Layout holds as Generic_Equipment the Equipment of entities that the Inventory holds as Storage_Resources, the Layout places each such entity's Storage_Equipment in a Storage_Rack within one of the entity's allowed Rows. Every other Equipment item of the Previous_Layout whose entity keeps its Equipment_Kind, and that no exception of hall-model Requirement 3, criterion 30 moves, keeps its Rack_Slots. Every Rack of the Previous_Layout that no such exception removes keeps its Row and position, a Generic_Rack left without Equipment included.

**Validates: Requirements 11.6, 11.7, 11.11**

### Property 17: Every Storage_Type is in the client's storage category

*For all* entries of `STORAGE_TYPES` and all letter-case variants of each entry, `resourceCategoryOf` in the client gives `storage`.

**Validates: Requirements 10.5, 10.6, 10.9**

### Property 18: The Compute_Extension and the Network_Extension read nothing of a Storage_Type

*For all* generated provider data of the mock clients, which holds resources of every Storage_Type beside the instances, virtual machines, interfaces, and networks, no entity, Component, or Link that the Compute and Network Provider_Support readers report has an identifier that `providerTypeOfId` maps to a Storage_Type or that equals the id of a listed storage resource, and no such reader calls `listResources`. *For all* generated simulation inputs, the Compute part of `generateWorld` and `NETWORK_SIMULATION.generate` report no fallback resource, no item whose `providerType` field is a Storage_Type, and no identifier with the prefix `sim:generic:`.

**Validates: Requirements 10.14**

### Property 19: A Storage_Resource gets the Console_Link of the same resource as a Generic_Resource

*For all* identifiers and Regions, `azureGenericConsoleLink` gives the same result for a target of kind Storage_Resource as for a target of kind Generic_Resource with the same identifier and Region, and undefined for every other kind.

**Validates: Requirements 4.13**

## Error Handling

The Generic_Extension adds no new error category. It uses the paths that hall-model and administration built, with the changes of design choices 4 and 8.

- **A refused resource list.** Where AWS refuses `ListIndexes` or `DescribeRegions` for lack of permission, or Azure refuses `Resources - List` (`AuthorizationFailed`), the reader rejects with a refused read, and Resource Graph is not asked. The Production_Adapter leaves out the Generic_Resources, completes the retrieval with the other readers' items, and records one `IncompleteRead` for each kind of the reader, since the storage amendment one for Generic_Resource and one for Storage_Resource (hall-model design choice 17; administration Requirement 2, criterion 25; design choice 23). An AWS refusal of the aggregator Region's `ListResources` falls back to per-Region reads, and a refusal in one Region records that Region and keeps the others (design choice 7). An authentication error, a rate-limit response, or another provider error fails the retrieval as any other read does. No provider message, which might echo a credential, reaches a record: problem texts hold the service, the operation, the Region, and the error code only.
- **A partial list (AWS).** A Region without an index of its own gives a partial list and no error. The AWS reader reports it through `RawExtensionItems.incompleteReads`, one record per Region (design choice 4), which normalization turns into `incomplete-data` problems that administration shows with the Cloud_Connection and the Region (Requirement 4, criterion 6; decisions item 13). Users who are not Administrators see no notice.
- **Missing zones (Azure).** Where Resource Graph refuses the zones query for lack of permission, the read does not fail and is no refused read of the list. The client gives every resource of the complete list with `zonesUnavailable: true`, the reader places each Generic_Resource in the Availability_Zone named after its Region and reports one `IncompleteRead` of kind Generic_Resource without a Region, and normalization turns it into an `incomplete-data` problem that administration shows with the other problems of the Cloud_Connection (Requirement 4, criterion 7; decisions item 18; design choices 4 and 9). The problem text names Resource Graph and the error code only. The record disappears with the first successful full read in which Resource Graph answers, and the Generic_Resources then move to their zones. Any other Resource Graph error fails the retrieval as any other read error of its class does.
- **A resource reported as something else.** `classifyFallbackResources` drops a resource that any reader reports as an entity, Component, or Link, compared without case on Azure (design choice 10), and a resource whose provider type the Cloud_Connection excludes, so no resource appears twice and the excluded types are left out (hall-model Requirement 9, criteria 29 and 31; decisions item 14).
- **A Generic_Resource with no health status.** It has no input Health_Signal, so the Health_Aggregator assigns it Unknown, and the opt-out keeps it out of its Rack's Health_State (Requirement 3, criteria 5 and 6). This is the normal case for both real providers, not an error.
- **A simulation count out of range.** The registry aborts startup and names the Extension, the count, and the range (hall-model Requirement 1, criterion 28).
- **A disabled Generic_Extension.** The registry holds only enabled declarations, so `providerSupportsFor` (`adapters/provider-support.ts`) collects no Provider_Support of the Generic_Extension and no resource list is read, and `providerCapabilitySet` gives no `generic-resources` feature. `generateWorld` runs no generator of it, finds no fallback kind among the enabled declarations, and reports no fallback resource. The Inventory therefore holds no Generic_Resource and no Storage_Resource (Requirement 8, criterion 2; hall-model Requirement 9, criterion 11), and nothing has to be dropped.
- **A refused list with the storage kinds.** The generic reader reports both kinds, so a refused list now gives one `IncompleteRead` for each kind, Generic_Resource and Storage_Resource, through `#classify` (design choice 23). The records name no credential.
- **A storage resource listed more than once.** `splitStorage` keeps the first listing of each provider identifier, so normalization sees each Storage_Resource once and records no `duplicate-provider-id-skipped` problem for it (design choice 18). A listing of a left-out Storage_Type makes its identifier give no Storage_Resource from any listing.
- **A storage resource that another Extension also reports.** The assumption of decisions item 34 rules it out, and Property 18 checks it for the Compute_Extension and the Network_Extension. Should it happen, normalization keeps one entity under the key and records `duplicate-provider-id-skipped` for the other (`selectByKey` in `inventory/normalize.ts`), so the Inventory still holds one item per key and the Administrator sees the record.
- **A Layout_Definition from before the amendment.** An entry that names Generic_Equipment for a resource that is now a Storage_Resource is recorded as unmatched for Administrators, and the Storage_Equipment is placed as if the entry were absent (Requirement 11, criterion 8; design choice 24). An entry that names Storage_Equipment in a Generic_Rack makes the Layout_Parser reject the file at upload (administration Requirement 3, criterion 6).
- **A Storage_Slots_Per_Rack out of range.** The Backend_Configuration's `rackKindSlots.Storage_Rack` outside 1 to 48 stops startup through `validate-declarations.ts`, and a Layout_Definition value outside the range is rejected by its schema, as for every Rack_Kind (hall-model Requirement 9, criteria 2 and 6; design choice 21).

No credential reaches the extension package: the reader receives a pre-built client (design choice 2), and the backend clients put only secret-free problem text into records.

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run`, never in watch mode. `@rackwalk/extension-generic` cannot depend on `@rackwalk/backend`, because the backend depends on it. So the extension package holds only tests that need no backend, and every test that needs the Health_Aggregator, the Layout_Mapper, the registry, normalization, or a client lives in `@rackwalk/backend` or `@rackwalk/client`. Build before typecheck and test, since both use the built output of `@rackwalk/contract` and `@rackwalk/extension-generic`.

### Property-based tests

Each correctness property is one property-based test, at least 100 iterations, tagged `Feature: generic-resources, Property {number}: {property text}`.

| Property | Package and file | What it runs |
|---|---|---|
| 1 | backend, `test/generic-extension.health.property.test.ts` | The backend Health_Aggregator with a registry of the Compute and Generic modules, over generated Generic_Resources with any `status` value or none |
| 2 | backend, `test/generic-extension.rack-health.property.test.ts` | `mapLayout` and `computeHealth` over Inventories that mix Generic_Resources with and without a status |
| 3 | extension-generic, `test/provider-mapping.property.test.ts` | Both readers with a fake client whose `listResources()` returns generated records: AWS-shaped (ARNs, no zones, a `Name` tag present, empty, or absent, Regions absent, empty, `global`, or named) and Azure-shaped (resource ids, zero, one, or several zones, a name present or absent), generated `incompleteRegions`, and a generated `zonesUnavailable` |
| 4 | extension-generic, `src/simulation.generate.property.test.ts` | The generator over generated counts (including 0 per zone, 0 without a zone, and 0 and 100 percent) and `compute` inputs with several Regions and zones, and Regions without zones; the random source is a stub from `test/support/no-draw-random.ts` that throws on any draw |
| 5 | backend, `test/generic-extension.simulated-health.property.test.ts` | `generateWorld` with the Compute and Generic modules, normalization, and the Health_Aggregator, over `arbSimSettings`-style settings with Fault_Rate 0 and `percentWithoutStatus` 0, and seeds |
| 6 | backend, `test/generic-extension.disable.property.test.ts` | hall-model's Property 33 setup for the Generic_Extension: the same Inventory, Layout_Definition, and Previous_Layout mapped with the Generic module enabled and disabled, reusing hall-model's inventory, layout-definition, and previous-layout arbitraries (`test/support/arb/`); since the amendment the Inventories hold Storage_Resources and the Previous_Layouts hold Storage_Racks |
| 7 | backend, `test/generic-extension.storage-health.property.test.ts` | The Health_Aggregator with the Compute and Generic modules, over pairs of a Storage_Resource and a Generic_Resource with the same generated `status` or none |
| 8 | backend, `test/generic-extension.storage-rack-health.property.test.ts` | `mapLayout` and `computeHealth` over Inventories that mix Storage_Resources with and without a status |
| 9 | backend, `test/storage-partition.property.test.ts` | `splitStorage` (imported from `@rackwalk/extension-generic`), `buildLeftOutCheck`, and `classifyFallbackResources` over generated listings with repeated ids, case variants of Storage_Types, generated Storage_Type lists, left-out lists drawn partly from the listed types, and reported ids drawn from the non-storage listings |
| 10 | backend, `test/generic-extension.storage-key.property.test.ts` | Normalization of the same generated resource once as a fallback resource and once as a Storage_Resource entity, under generated Cloud_Connection identifiers |
| 11 | backend, `src/adapters/left-out-check.property.test.ts` | `buildLeftOutCheck` against `classifyFallbackResources` over generated lists and types, with entries changed in case and padded with white space |
| 12 | backend, `test/generic-extension.left-out.property.test.ts` | The Simulated_Adapter, and the AWS and Azure Production_Adapters through their registrations with the mock SDKs whose lists hold generated resources of Storage_Types and other types, each over generated left-out lists; the full read and `readOne` of each listed resource |
| 13 | backend, `test/generic-extension.simulated-split.property.test.ts` | `generateWorld` with the Compute module and a Generic module whose generator is `generateGenericItems` under a generated Storage_Type list, over generated settings, seeds, and left-out lists, compared with the same world under both lists empty |
| 14 | backend, `test/generic-extension.storage-racks.property.test.ts` | `mapLayout` over generated Inventories, Layout_Definitions, and Previous_Layouts, including Previous_Layouts built by mapping the Inventory with its Storage_Resources turned into Generic_Resources |
| 15 | backend, `test/generic-extension.no-storage-layout.property.test.ts` | `mapLayout` with the Generic declaration and with a variant without the three storage kinds, over Inventories, Layout_Definitions, and Previous_Layouts without storage items |
| 16 | backend, `test/generic-extension.re-placement.property.test.ts` | A Previous_Layout made by mapping an Inventory in which a generated subset of resources are Generic_Resources, then a mapping of the same Inventory with that subset as Storage_Resources |
| 17 | client, `src/extensions/generic/resource-categories.property.test.ts` (existing file, one more property) | `resourceCategoryOf` over every entry of `STORAGE_TYPES` with generated letter-case variants |
| 18 | backend, `test/storage-types-not-read.property.test.ts` | The Compute readers and the Network readers against recording fake clients with generated data and resources of every Storage_Type, and the Compute part of `generateWorld` and `NETWORK_SIMULATION.generate` over generated inputs; `providerTypeOfId` from `test/support/provider-type-of-id.ts` |
| 19 | extension-generic, `src/provider/azure.console-link.property.test.ts` | `azureGenericConsoleLink` over generated ARM-shaped ids and Regions, for both kinds and for other kind names |

The extension package's helpers, such as the stub random source and the `ProviderResource` arbitraries, sit in `packages/extension-generic/test/support/`. The determinism of the generated data is hall-model's Property 1; Property 4 adds that the generator draws nothing, which makes the Generic part of that property hold by construction.

### Unit and example tests

In `@rackwalk/extension-generic`:
- the declaration: name `Generic`, `enabledByDefault`, the feature `generic-resources`, the fallback kind, the empty Component, Link, Association, Operation, setting, and Topology lists and no View_Layer (Requirement 1); the Equipment_Kind height, Rack_Kind, `noDataOptOut`, and default row placement, and the Generic_Rack slot count and `last` position (Requirement 2); the two fields with their labels, types, and display and search marks (Requirement 2, criterion 6; Requirement 5, criteria 4 and 5); the three default Health_Rules in order (Requirement 3); the appearance identifiers (Requirement 5, criterion 1); the counts and the fault (Requirement 6, criterion 1);
- the three conditions on `ok`, `warning`, `fault`, another value, and none;
- the generator example of Requirement 6, criterion 6 (20,000 resources in one Data_Hall, 12,000 Generic_Resources and 8,000 Storage_Resources since the amendment);
- the storage kinds of the declaration: the entity kind with its fields, marks, and Health_Signal; Storage_Equipment with height 1, the only Rack_Kind Storage_Rack, the appearance identifier, no row placement, and the opt-out; Storage_Rack with 40 Rack_Slots, `last`, and its Overview_Map identifier; both kinds in the three Health_Rules and in `generic-resources`, and no other feature; the second fault; `fallbackKind` still Generic_Resource and `settings` still empty (Requirement 1, criteria 5 and 6; Requirement 9, criteria 1 to 5 and 7; Requirement 11, criteria 1 to 3 and 5; Requirement 12, criterion 1);
- `STORAGE_TYPES` equals the nine types of Requirement 10, criterion 1, and `isStorageType` ignores case (in `@rackwalk/contract`, `src/storage-types.test.ts`);
- `splitStorage` examples: a repeated storage listing gives one entity; a left-out storage listing gives none; a non-storage listing passes unchanged;
- the readers: both kinds in `kinds`; the AWS record text names both kinds; the Azure zones text names both kinds; `azureGenericConsoleLink` builds the address for a Storage_Resource.

In `@rackwalk/backend`:
- the registry with the default modules: the Generic_Extension enabled without a setting and disabled by `enabled: false` (Requirement 1, criterion 2); the AWS and Azure Capability_Sets include `generic-resources` (Requirement 4, criteria 1 and 5);
- `AwsClient.listResources` with the mock SDK: aggregator mode; per-Region mode without an aggregator; aggregator refused with fallback; one Region refused with `UnauthorizedException` and the others read; Regions without an index reported incomplete and Regions with a local index not; `MaxResults: 500` on every `ListResources` request and paging until no `NextToken`; tags read from the `tags` property;
- `classifyReadError`: `AccessDeniedException` and `UnauthorizedException` from Resource Explorer are refused reads, the same codes from EC2 stay provider errors, `UnauthorizedOperation` from EC2 stays refused, `ThrottlingException` is a rate-limit response for both services, and problem texts name the service and hold no SDK message (`AWS_MOCK_SECRET` absent);
- `AzureClient.listResources` with fake APIs: zones from the Resource Graph map by lower-cased id and `zonesUnavailable: false`; a Resource Graph `AuthorizationFailed` gives every resource without zones and `zonesUnavailable: true` and does not reject; a Resource Graph 401 or 429 rejects as an authentication error or a rate-limit response; a Resource Manager `AuthorizationFailed` a refused read, with no Resource Graph query made;
- `classifyFallbackResources` with `caseInsensitiveProviderIds`: a listing whose id differs from a reported VM's id only in case is dropped, two listings that differ only in case give one entity, and the exact mode is unchanged;
- `ProductionAdapter`: two Regions without an index give two `incomplete-data` records; a reader's records and a refused reader's records combine as design choice 4 states; on Azure, a refused Resource Graph query gives an `ok` retrieval with one `incomplete-data` record of kind Generic_Resource, without a Region, and with the zones text, while a refused Resource Manager list gives one record with the refused-read text and no zones record; the source of each kept fallback resource is found (a `readOne` of a Generic_Resource re-runs its reader and finds it);
- the fault pool: a Generic_Resource without a status is never faulted while faults run, and one with a status is (design choice 6); since the amendment, a Storage_Resource with a status is faulted to `warning` or `fault` and one without is not (Requirement 9, criterion 7);
- the Left_Out_Check wiring: a recording reader receives `isLeftOut` in the full read and in `readOne`, and a recording generator receives it in `generateWorld` (Requirement 10, criterion 10);
- the AWS and Azure Capability_Sets still include `generic-resources` with the two-kind reader, and a refused list gives one `incomplete-data` record for each kind (design choices 22 and 23);
- the Layout_Mapper with the Compute, Network, and Generic modules: new Racks of one Row stand in the order Generic_Rack, Network_Rack, Storage_Rack (Requirement 11, criterion 4); a Layout_Definition entry that names Generic_Equipment for a Storage_Resource is recorded as unmatched and the entity is placed in a Storage_Rack (Requirement 11, criterion 8); `rackKindSlots.Storage_Rack` from the Backend_Configuration and from a Layout_Definition sets the Storage_Rack slot count, and the export writes it (design choice 21).

In `@rackwalk/client`, since the amendment:
- `GENERIC_CLIENT_PART` registers `generic-storage-unit` and `generic-storage-rack` with the Compute and Network parts without a conflict; the storage marker's pattern and text differ from those of every other registered Equipment appearance; the storage cell's look differs from every other registered Overview_Map look and from `PLAIN_OVERVIEW_LOOK`; the storage Rack resolves to the plain frame tint (Requirement 12, criteria 1 to 3);
- the storage category holds every entry of `STORAGE_TYPES` and the six snapshot and backup types, 15 in all (Requirement 10, criterion 6; decisions item 21);
- the Legend lists `stacked-bar-band` with its words;
- a displayed state with Storage_Resources: the Health_Summary has a Storage Equipment row apart from Generic Equipment, the Filter offers Storage Equipment and matches its provider type and tags, the Rack label's second line reads `Storage_Rack` (`rackLabelLines` in `render-model/static-hall.ts` draws the Rack_Kind's name as declared) and the Overview_Map cell's accessible name reads Storage Rack (`kindLabel`), and the tooltip and details show the provider type and tags (Requirement 12, criteria 4 to 7, without the Fallback_View).

In `@rackwalk/client`:
- `equipmentInstance` with a `field` label: a string, a number, a list, an absent value (falls back to `text`), a value longer than `maxLength` with `keep: "start"` and `keep: "end"`, the em height above 16 code points, and characters outside the atlas;
- `GENERIC_CLIENT_PART` with `COMPUTE_CLIENT_PART`: no conflict, the `generic-rack` look differs from Host_Rack, VM_Rack, and the plain cell, and the `generic-unit` marker and label resolve (Requirement 5, criteria 1 to 3).

### Changes to existing tests

- The mock SDK (`test/support/mock-aws-client.ts`) and the Azure fake APIs implement the new interfaces, with the defaults described under "The backend provider clients", so existing Production_Adapter tests see no Generic_Resource and no new record. Tests that assert an exact Capability_Set for AWS or Azure under `EXTENSION_MODULES` gain `generic-resources`.
- Tests that start the backend with `EXTENSION_MODULES` and a simulated Cloud_Connection now also get the default Generic_Resources (20 per Availability_Zone and 10 per Data_Hall), so tests that assert exact entity, Equipment, Rack, or Row counts under the default modules, `example.smoke.test.ts` among the candidates, must be checked and updated. The task runs the whole suite to find them.
- The fault-pool refinement (design choice 6): in `schedule.test.ts`, "sets the declared values, three in ten Critical, spread over the kinds by count" computes each kind's expected share from every item of the kind, uncabled Fixture_Ports included, and `faultableCount` counts every fallback resource; both must count only the items in the refined pool. In `fault-recovery.property.test.ts`, the regression case pinned to seed 0 ("checks the inputs where a migration moves a VM off the faulted Component's Host") expects the first fault on port 0 of Host 0; where that port reports no fault signal, the slot now draws another item, so the task re-runs the case and re-pins it to a seed and settings that give the scenario again. The sampling test pinned to seed 10,009 still expects faults of every fault kind; the task confirms it. With the fixture data, no pooled item reports only part of its fault's signals, so the added-signal branch of `applyFault` and `restoreSignals` is no longer reached by Property 4; the branch stays, and the task adds an example test that faults an item reporting one of two fault signals. `determinism.property.test.ts` asserts reproducibility, not pinned values, and needs no change. No other simulated test pins which item a fault lands on.
- The storage amendment: under the default modules, a simulated Cloud_Connection now reports 8 Storage_Resources and 12 Generic_Resources per Availability_Zone, and 4 and 6 for the resources without a zone, because 20 and 10 are multiples of 5 (design choice 25). Tests that assert Generic_Resource, Generic_Equipment, Generic_Rack, Rack, or Row counts under the default modules must be checked and updated. The task runs the whole suite to find them, `example.smoke.test.ts` among the candidates. `simulation.test.ts` and `simulation.generate.property.test.ts` in `@rackwalk/extension-generic` read `fallbackResources` only, and they now read both outputs. `provider-mapping.property.test.ts` expects every record as a fallback resource, and it now expects the records of Storage_Types as Storage_Resource entities (Property 3). `azure.test.ts` checks `AZURE_ZONES_UNAVAILABLE_PROBLEM` and the Console_Link of other kinds, and Storage_Resource now gets a link. A Storage_Resource entry in the fault pool can move a fault slot of a seed-pinned test that loads the Generic_Extension (design choice 25). The client's `appearances.test.ts` and `network/appearances.test.ts` list the registered appearances and Rack_Looks, and they gain the storage entries (the storage Rack with the plain tint).

### Integration tests (few, representative, in `@rackwalk/backend/test/`)

- **AWS and Azure resource reads:** a Production_Adapter read through the registrations with the mock SDKs, whose lists hold resources that overlap reported VMs (on Azure in another casing) and resources of an excluded type; the overlapping and excluded resources are dropped, the rest become Generic_Resources with the mapped fields, an AWS Region without an index produces an `incomplete-data` record naming the Cloud_Connection and the Region, and Azure with an answering Resource Graph produces none (Requirement 4, criteria 2 and 6).
- **Azure without zones:** the Inventory_Service with the Azure registration and a fake Resource Graph that refuses the query: every listed resource is still a Generic_Resource, zonal resources included, each in the Availability_Zone named after its Region; the Cloud_Connection's recorded problems hold one `incomplete-data` problem of kind Generic_Resource without a Region; the retrieval does not mark the Cloud_Connection Unavailable. A second full read with Resource Graph answering moves the zonal resources to their zones and leaves no such problem (Requirement 4, criterion 7; hall-model design choice 17).
- **Simulated faults:** the Simulated_Adapter with the Generic_Extension enabled, `percentWithoutStatus` 50, and a Fault_Rate: faulted Generic_Resources report `status: warning` or `fault` (Degraded or Critical), no-status Generic_Resources stay Unknown and uncounted, and a fault recovers to the prior Health_Signals (Requirement 6, criterion 5).
- **End to end on the Simulated_Adapter:** the backend with the default modules: Generic_Equipment lands in Generic_Racks that stand last in their Row, resources without a zone land in a Row without an Availability_Zone, a Region holding only Generic_Resources gets a Data_Hall, and a search for `simulated=true` finds a Generic_Resource (Requirement 2; Requirement 4, criterion 4; Requirement 5, criterion 5; hall-model Requirement 2, criterion 10). Since the amendment: Storage_Equipment lands in Storage_Racks after the Generic_Racks of its Row, a search for `storage bucket` finds Storage_Resources, and the Storage_Resources carry Health_States.
- **Storage in an existing Data_Hall:** the Inventory_Service with a stored Previous_Layout from before the amendment, in which disks and storage buckets stand as Generic_Equipment. After the first full refresh, each of them stands in a Storage_Rack, every other Equipment item and every Rack keeps its place, the emptied Rack_Slots of the Generic_Racks are free, and a search, a selection, and a View_Link by the old key still find each resource (Requirement 11, criteria 6, 7, and 11; Requirement 10, criterion 8).
- **Left-out storage types:** a Cloud_Connection that lists `ec2:volume` (AWS mock) or `Microsoft.Compute/disks` (Azure fake) as a type to leave out reports neither Generic_Resources nor Storage_Resources of that type, while `EC2:Volume` stays a Storage_Resource where only `ec2:volume` is listed (Requirement 10, criteria 3, 4, and 11).
- **Incomplete and zone-less storage:** the AWS integration above with Storage_Types in the list produces one record per Region whose text names both kinds; the Azure integration without zones puts zonal disks in the Region-named Availability_Zone and the record names both kinds (Requirement 4, criteria 11 and 12).

### Performance tests (benchmark, not PBT)

The bench harness runs with `RACKWALK_BENCH_PROFILE=generic` (design choice 16): one Data_Hall with 2,000 Hosts, 20,000 VMs, and 20,000 Generic_Resources and Storage_Resources together (12,000 and 8,000 since the amendment, in 302 Generic_Racks and 200 Storage_Racks), with the Compute_Extension and the Generic_Extension as the only enabled Extensions (Requirement 7; decisions items 17 and 32; design choice 30). `bench/hall-data.perf.ts` checks the counts in the served state and then measures:
- the Layout-and-state response against the 8 seconds of hall-model Requirement 7, criterion 1 (Requirement 7, criterion 1);
- a 1,000-change State_Sync update (500 VMs, 250 Generic_Resources, 250 Storage_Resources) to 50 signed-in clients against the 20 seconds of hall-model Requirement 7, criterion 2, and the first full refresh against the 30 seconds of hall-model Requirement 7, criterion 3 (Requirement 7, criterion 2). Such a Data_Hall is outside the compute scale, so the 3- and 5-second bounds of hall-model Requirement 7, criteria 4 to 6 do not apply (decisions item 16).

`bench/client/benchmark-walk.walk.ts` with the same profile measures, on Reference_Hardware, at least 30 frames per second over each 60 seconds of the Benchmark_Walk, a navigable Hall_View within 15 seconds over 50 Mbps, and a 1,000-change update shown within 1 second of receipt (hall-view Requirement 8, criteria 1 to 3; Requirement 7, criterion 3). As decisions item 9 records, no measurement supports the generic scale yet; these runs produce it. The Fallback_View budget (Requirement 7, criterion 4) is deferred with the rest of the fallback-view work.

### Why not property-based everywhere

Declaration contents, the Capability_Set wiring, and the appearance registration are fixed data checked once, so example tests catch a mistake and 100 iterations add nothing. The client reads, the incomplete-data records, the error classification, and the simulated faults test wiring and provider behaviour through mock SDKs, so they are example and integration tests. The timing budgets do not vary with generated input and are measured. The fallback-kind partition and the simulation determinism are hall-model's properties and are not duplicated here.
