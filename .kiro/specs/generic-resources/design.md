# Design Document: generic-resources

## Overview

The Generic_Extension is the second Extension of Rackwalk. It keeps the product's rule that whatever a cloud account holds is shown in the hall. A resource that is no Host, no VM, and no item of any other enabled Extension becomes a Generic_Resource, drawn as Generic_Equipment in a Generic_Rack of its zone and labelled with the provider's name for its type (Assumption 14; decisions items 1 and 14).

hall-model already defines most of the extension points that a fallback-kind Extension needs: the fallback kind and its classifier (hall-model Requirement 9, criteria 29 to 31; hall-model design Property 31), the Equipment-without-health-data opt-out (hall-model Requirement 4, criterion 22), the simulation definition with counts and faults, the Provider_Support coverage rule (hall-model Requirement 9, criterion 28), and the Capability_Set feature gate. hall-view draws Extension Equipment and Overview_Map Racks from registered appearances and finds Extension entities through the declared search fields. administration runs the Production_Adapters and carries the incomplete-data records of a read. The Generic_Extension still needs a set of changes to shared code, listed in "Changes to shared code" below. Each of them is a generic option or method that any Extension or provider can use, so the Generic_Extension takes effect only through its declaration, its Provider_Supports, its appearances, and core extension points (Requirement 8, criterion 3).

The design rests on four decisions:

1. **One Extension module, built like the Compute_Extension.** The Generic_Extension is an `ExtensionModule`: a data `ExtensionDeclaration` plus the code the declaration names (the Health_Rule conditions, the simulation generator, and one Provider_Support per Production_Adapter). It lives in a new workspace package `@rackwalk/extension-generic`. The backend lists the module in `EXTENSION_MODULES`, so the registry loads it as it loads the Compute_Extension (design choice 1).
2. **Reads go through the backend's provider clients.** A Provider_Support reader never sees a credential; it receives a pre-built provider client (`ProviderReadContext.client`). The AWS and Azure Provider_Supports read the account's resource list through a new `listResources()` method on the backend's `AwsClient` and `AzureClient`, which already hold the Cloud_Connection's credentials, the SDK wiring, and the error classification (design choices 2, 7 to 9).
3. **Health only where the provider reports it.** Neither AWS nor Azure gives a health status in its resource list, so every Generic_Resource of a real provider is Unknown. The opt-out of Generic_Equipment keeps such a resource out of its Rack's Health_State (Requirement 3, criterion 5; decisions item 6). Only the Simulated_Adapter can turn a Generic_Resource Degraded or Critical in this release.
4. **One label per item, drawn from a field.** The front of each Generic_Equipment item shows the resource's provider type. The appearance registry gains a generic way to draw a field value of the represented entity as a face label (design choice 12).

### Scope and non-goals

In scope now: the Extension_Declaration (Requirements 1 to 3, 5, 6); the AWS and Azure Provider_Supports and the resource-list reads, since administration is built (Requirement 4); the appearances of Generic_Equipment and of the Generic_Rack Overview_Map cell (Requirement 5); the simulation definition (Requirement 6); the response-time, State_Sync, and Hall_View budgets at the generic scale with the Compute_Extension and the Generic_Extension as the only enabled Extensions, measured with the existing bench harness (Requirement 7, criteria 1 to 3; decisions item 17); and the pluggability checks (Requirement 8). The property, invariant, and model-based criteria of Requirements 3, 6, and 8 become fast-check correctness properties.

Deferred until fallback-view is built (user decision for this design): the 2D presentation of Generic_Equipment through the Fallback_View's generic entries (Dependencies item 6; fallback-view Requirement 3) and Requirement 7, criterion 4 (the Fallback_View load, update, and expansion times at the generic scale). fallback-view builds on vm-operations, and neither has a design or code yet. These parts take effect once fallback-view is built and are out of this spec's tasks and testing strategy. Everything else in `requirements.md` is in scope.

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

## Architecture

### Where the pieces live

```mermaid
flowchart TB
  subgraph contract["@rackwalk/contract"]
    PR[ProviderResource<br/>AwsResourceReadClient<br/>AzureResourceReadClient]
    ZOR[zoneOrRegion]
    REI[RawExtensionItems.incompleteReads]
  end

  subgraph gen["@rackwalk/extension-generic (new package)"]
    DECL[declaration.ts<br/>ExtensionDeclaration, GENERIC_KINDS]
    HEALTH[health.ts<br/>status conditions]
    SIM[simulation.ts<br/>resource generator]
    PAWS[provider/aws.ts<br/>reader + mapping]
    PAZ[provider/azure.ts<br/>reader + mapping]
    IDX[index.ts<br/>genericExtension module]
  end

  subgraph backend["@rackwalk/backend"]
    MODS[extensions/modules.ts<br/>EXTENSION_MODULES]
    REG[Extension_Registry]
    AWSC[adapters/aws/client.ts<br/>AwsClient.listResources]
    AZC[adapters/azure/client.ts<br/>AzureClient.listResources]
    PROD[ProductionAdapter<br/>stages, incompleteReads, source map]
    CLASS[fallback-classifier.ts<br/>case option]
    SIMAD[Simulated_Adapter<br/>generate + fault pool]
  end

  subgraph client["@rackwalk/client"]
    GAPP[extensions/generic/appearances.ts<br/>generic-unit, generic-rack]
    GTHREE[extensions/generic/three-appearances.ts]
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

  PA->>GR: read({ client: CL, compute })
  GR->>CL: listResources()
  CL->>P: list the account's resources (paged)
  P-->>CL: resources (+ indexes per Region, AWS; zones, Azure)
  CL-->>GR: { resources, incompleteRegions } (AWS) or { resources, zonesUnavailable } (Azure)
  GR-->>PA: RawExtensionItems { fallbackResources, incompleteReads }
  PA->>PA: fold incompleteReads (one per kind and Region)
  PA->>PA: #assemble: classifyFallbackResources over every reader's items
```

The classifier that removes resources already reported as something else, and resources of an excluded type, is hall-model's `classifyFallbackResources` (hall-model design Property 31; hall-model Requirement 9, criteria 29 and 31). The Generic_Extension adds no classification rule of its own; design choice 10 adds a comparison option that the Azure registration selects.

### Design choices

These numbered choices record the points this spec decides. Later text and tasks cite them as "design.md, design choice N". Choices 1 to 6 keep their earlier numbers; choices 7 to 16 are new.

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
    - With one Region of 4 Availability_Zones, 4,500 per zone, and 2,000 without a zone, the generator makes 4 × 4,500 + 2,000 = 20,000 Generic_Resources in one Data_Hall (Requirement 6, criterion 6).

14. **A read on request of a Generic_Resource re-lists the account, and this is accepted.** `ProductionAdapter.readOne` reads a fallback resource by running its reader again and selecting the item, because a `ProviderKindReader` has no single-item read. For a Generic_Resource that is a whole `listResources()`: on AWS about 40 Resource Explorer requests per 20,000 resources plus `ListIndexes` and `DescribeRegions`, on Azure about 20 Resource Manager pages and one Resource Graph query. The only caller of `readOne` is `StateSync.requestCurrentState`, which vm-operations calls for the target of an Operation (`sync/state-sync.ts`). Generic_Resources have no Operations (Requirement 1, criterion 5), so no read on request targets one in this release. A single-item read would need, on Azure, the api-version of each resource type for `resources.getById`, and on AWS a filtered `Search`; neither pays for itself without a caller. A later spec that reads Generic_Resources on request adds a single-item read to the reader.

15. **The reader of each kept fallback resource is found through a map.** `#assemble` today finds the stage of each kept fallback resource by scanning every stage's `fallbackResources` for it, which at 20,000 resources is about 2 × 10⁸ comparisons. While it collects the candidates, `#assemble` records the first source (`support`, `reader`) of each provider identifier in a `Map`, and the loop over the kept resources looks the source up there. The work is linear in the number of listed resources.

16. **The bench harness takes a profile.** `bench/support/scale-hall.ts` enables the Compute_Extension and the fixture Extension, whose declaration has the fallback kind `FIXTURE_KINDS.resource`. Enabling the Generic_Extension beside it would abort startup, because at most one fallback kind may be enabled (hall-model Requirement 9, criterion 30). Its 1,000-change rounds are built from fixture kinds. `scale-hall.ts` therefore gains a `ScaleHallProfile`, `fixture` (default, unchanged) or `generic`, which `scaleHallConfig`, `createScaleHall`, and `startScaleHall` take, and which both benchmarks read from the environment variable `RACKWALK_BENCH_PROFILE`. The profile gives the module list, the `extensions` section, the Simulated_Adapter counts, the counts that the benchmark checks before it measures, and the change mix of a round. The `generic` profile (Requirement 7; decisions item 17):
    - modules `[computeExtension, genericExtension]`, so the Compute_Extension and the Generic_Extension are the only enabled Extensions;
    - one Region of 4 Availability_Zones, 500 Hosts and 5,000 VMs per zone (the 2,000 Hosts and 20,000 VMs of the scale target), Migration_Rate and Fault_Rate 0, and the Generic counts `resourcesPerAvailabilityZone: 4500`, `resourcesPerDataHallWithoutZone: 2000`, `percentWithoutStatus: 0`, so every Generic_Resource reports a status and a round can change it;
    - expected counts: 2,000 Hosts, 20,000 VMs, 20,000 Generic_Resources, and at least 502 Generic_Racks (113 per zone for 4,500 at 40 Rack_Slots, and 50 for the 2,000 without a zone, more only where a Row boundary leaves a Rack part-filled), which the benchmark checks as a lower bound and reports;
    - a round of 1,000 changes: 500 VMs to `status: fault` and 500 Generic_Resources to `status: warning`, each round other items (`spread` with strides of 40).
    The probe, the waiting, and the sign-in stay as they are. The Generic module list comes from `@rackwalk/extension-generic`, which the backend declares.

## Components and Interfaces

### The Extension_Declaration (`@rackwalk/extension-generic/src/declaration.ts`)

The declaration is data, with no functions, so the registry validates it and tests can generate variations of it. The module exports `GENERIC_EXTENSION_NAME = "Generic"`, `GENERIC_FEATURE = "generic-resources"` (spelled like `virtual-machines` in `COMPUTE_FEATURES`), and `GENERIC_KINDS = { resource: "Generic_Resource", equipment: "Generic_Equipment", rack: "Generic_Rack" }`. It states, in the shapes of `@rackwalk/contract`:

- `name: "Generic"`, `enabledByDefault: true` (Requirement 1, criteria 1 and 2).
- One `entityKinds` entry, `Generic_Resource`, with the Health_Signal `status` (`valueType: "string"`, the contract's `STATUS_SIGNAL`) and the fields of design choice 5: `providerType` (label "Provider type", `string`, `forDisplay: true`, `searchField: true`) and `tags` (label "Tags", `string-list`, `searchField: true`) (Requirement 2, criterion 6; Requirement 3, criterion 1; Requirement 5, criteria 4 and 5).
- One `equipmentKinds` entry, `Generic_Equipment`: `entityKind: Generic_Resource`, `height: 1`, `rackKinds: [Generic_Rack]`, `appearanceId: "generic-unit"`, no `rowPlacement` (the default `rows-without-availability-zone`), and `noDataOptOut: true` (Requirement 2, criteria 1, 2, and 5; Requirement 3, criterion 5; Requirement 5, criterion 1).
- One `rackKinds` entry, `Generic_Rack`: `declaredSlotCount: 40`, `equipmentKinds: [Generic_Equipment]`, `position: "last"`, `overviewAppearanceId: "generic-rack"` (Requirement 2, criteria 3 and 4; Requirement 5, criterion 1). The declared 40 is the default of Generic_Slots_Per_Rack; a Layout_Definition or the Backend_Configuration's `rackKindSlots: { "Generic_Rack": n }` overrides it (hall-model Requirement 3, criteria 22 and 29).
- Empty `componentKinds`, `linkKinds`, `associationKinds`, `operations`, `settings`, and `topologyEntries`, and no `viewLayer` (Requirement 1, criterion 5).
- `healthRules`, evaluated after any configured rule, in this order (Requirement 3, criteria 2 to 4): `generic-status-fault` (condition `statusFault`, Critical), `generic-status-warning` (`statusWarning`, Degraded), `generic-status-ok` (`statusOk`, Healthy), each with `kinds: [Generic_Resource]`.
- `capabilityFeatures`: one `FeatureDecl`, id `generic-resources`, `kinds: [Generic_Resource]`, no operations (Requirement 1, criterion 3).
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

The declaration's `simulation.faults` declares one fault for `Generic_Resource`: `degraded: { status: "warning" }`, `critical: { status: "fault" }` (Requirement 6, criterion 5; design choice 6).

The generator (`SimulationGenerator.generate`) receives `{ compute, counts, random }` and returns `{ fallbackResources }`, built by the rules of design choice 13. `operationChanges` is empty. The Simulated_Adapter needs no Provider_Support; it uses this generator, passes the resources through the classifier with the Cloud_Connection's excluded types (`generateWorld`, step 4), and reports them only where its Capability_Set includes `generic-resources`, which it does because the declaration has a simulation definition (`adapters/simulated/capabilities.ts`).

### The Provider_Supports (`src/provider/aws.ts`, `src/provider/azure.ts`)

Each holds one `ProviderKindReader` with `kinds: [Generic_Resource]`. The reader calls the client's `listResources()` and maps each `ProviderResource` to a `RawFallbackResource` by the Requirement 4 table. Both set the top-level `providerType`, which `classifyFallbackResources` matches against the Cloud_Connection's `excludedResourceTypes`, and the field `providerType` from the same value, so the drawn label and the excluded-type check agree (decisions item 5).

Mapping, by the table:

- **Identifier** `= record.id` (AWS Amazon Resource Name, Azure resource id as Resource Manager lists it).
- **Provider type** `= record.providerType`.
- **Name**: Azure uses `record.name`, or the last segment of the id after its final `/` where the name is absent. AWS uses the value of the `Name` tag where it is non-empty, otherwise the last part of the ARN after its final `/` or `:`, or the whole ARN where that part is empty.
- **Tags**: the `"name=value"` entries of `record.tags`, in name order (design choice 5).
- **Region**: `record.region`, or `global` where it is absent or empty; a Region given as `global` stays `global` (Requirement 4, criterion 4).
- **Availability_Zone**: AWS always `"none"`. Azure: the zone where `record.zones` holds exactly one, otherwise `zoneOrRegion(region, undefined)`, the Availability_Zone named after the Region, as for a VM without a zone (Requirement 4, criterion 3; decisions item 12; design choice 11). Where `zonesUnavailable` is true, the reader ignores any zones and places every resource in the Availability_Zone named after its Region (Requirement 4, criterion 7).
- **Status**: neither provider reports one, so the resource has no Health_Signal and is Unknown (Requirement 3; Requirement 4 table).

The AWS reader turns each `incompleteRegions` entry into an `IncompleteRead { kind: Generic_Resource, region, problem }` in `RawExtensionItems.incompleteReads` (design choice 4; Requirement 4, criterion 6). The problem texts name the Region and the reason without any credential value: "AWS Resource Explorer has no index in eu-west-1, so the Generic_Resources of eu-west-1 may be incomplete", or "AWS refused the Resource Explorer request ListResources in eu-west-1 (UnauthorizedException), so the Generic_Resources of eu-west-1 may be incomplete". The Azure reader reports one record without a Region where `listResources()` gives `zonesUnavailable: true`, and none otherwise (design choices 4 and 9; Requirement 4, criterion 7). Its problem text names the service and the error code and no provider message: "Azure Resource Graph refused the query for the zones of the resources (AuthorizationFailed), so every Generic_Resource stands in the Availability_Zone named after its Region and the Availability_Zones of the Generic_Resources may be wrong". It differs from the text of a refused Resource Manager list ("Azure Resource Manager refused the read for lack of permission (AuthorizationFailed)", `classifyAzureError`). Each Provider_Support covers `generic-resources`, because its reader reports `Generic_Resource`, the feature's only kind (`coversFeature` in `adapters/provider-support.ts`; Requirement 4, criteria 1 and 5).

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

*For all* `ProviderResource` records, the AWS reader and the Azure reader each map a record to a `RawFallbackResource` whose identifier is the record's id; whose provider type and `providerType` field are the record's type; whose Region is the record's Region, or `global` where the record has none or an empty one; whose Availability_Zone is `none` for AWS and, for Azure, the single zone where the record has exactly one and `zonesUnavailable` is false, and the Region name otherwise; whose name is the Azure resource name (or the id's last segment without one) or, for AWS, the non-empty `Name` tag value or the ARN's last part; whose `tags` field holds the record's tags as `name=value` entries in name order; and which reports no Health_Signal. For all `incompleteRegions` lists, the AWS reader reports exactly one `IncompleteRead` of kind Generic_Resource per listed Region, with that Region. For both values of `zonesUnavailable`, the Azure reader reports every record of the list, and reports exactly one `IncompleteRead` of kind Generic_Resource without a Region where `zonesUnavailable` is true and none where it is false.

**Validates: Requirements 4.3, 4.4, 4.7**

### Property 4: The simulation generates the configured resources

*For all* counts within their ranges and all `compute` inputs of Regions and Availability_Zones, the generator produces, in each Data_Hall, exactly `resourcesPerAvailabilityZone` Generic_Resources for each Availability_Zone and exactly `resourcesPerDataHallWithoutZone` Generic_Resources with no single Availability_Zone, in the order of design choice 13; resource `i` of a Data_Hall has the provider type `PROVIDER_TYPES[i mod 5]`; resource `i` reports no status exactly where `floor((i + 1) × p / 100) > floor(i × p / 100)` for `p = percentWithoutStatus`, so exactly `floor(n × p / 100)` of the Data_Hall's `n` resources report none, and every other resource reports `status: ok`; and the generator draws no number from its random source.

**Validates: Requirements 6.2, 6.3, 6.4, 6.6**

### Property 5: Generated resources are Healthy without faults or missing statuses

*For all* Simulated_Adapter settings within their ranges with a Fault_Rate of 0 and `percentWithoutStatus` of 0, and all random seeds, with no configured Health_Rule for the Generic_Resource kind, the Health_Aggregator assigns Healthy to every Generic_Resource of the generated world.

**Validates: Requirements 6.7**

### Property 6: Disabling the Generic_Extension removes exactly its resources

*For all* data that Cloud_Adapters report, Layout_Definitions, and Previous_Layouts, the Layout computed with the Generic_Extension disabled equals the Layout computed with it enabled, used as the Previous_Layout, after removing the Generic_Equipment, the Generic_Racks, and every Row that held only Generic_Racks; and with the Generic_Extension disabled no normalized Inventory contains a Generic_Resource.

**Validates: Requirements 8.1, 8.2**

## Error Handling

The Generic_Extension adds no new error category. It uses the paths that hall-model and administration built, with the changes of design choices 4 and 8.

- **A refused resource list.** Where AWS refuses `ListIndexes` or `DescribeRegions` for lack of permission, or Azure refuses `Resources - List` (`AuthorizationFailed`), the reader rejects with a refused read, and Resource Graph is not asked. The Production_Adapter leaves out the Generic_Resources, completes the retrieval with the other readers' items, and records one `IncompleteRead` for the Generic_Resource kind (hall-model design choice 17; administration Requirement 2, criterion 25). An AWS refusal of the aggregator Region's `ListResources` falls back to per-Region reads, and a refusal in one Region records that Region and keeps the others (design choice 7). An authentication error, a rate-limit response, or another provider error fails the retrieval as any other read does. No provider message, which might echo a credential, reaches a record: problem texts hold the service, the operation, the Region, and the error code only.
- **A partial list (AWS).** A Region without an index of its own gives a partial list and no error. The AWS reader reports it through `RawExtensionItems.incompleteReads`, one record per Region (design choice 4), which normalization turns into `incomplete-data` problems that administration shows with the Cloud_Connection and the Region (Requirement 4, criterion 6; decisions item 13). Users who are not Administrators see no notice.
- **Missing zones (Azure).** Where Resource Graph refuses the zones query for lack of permission, the read does not fail and is no refused read of the list. The client gives every resource of the complete list with `zonesUnavailable: true`, the reader places each Generic_Resource in the Availability_Zone named after its Region and reports one `IncompleteRead` of kind Generic_Resource without a Region, and normalization turns it into an `incomplete-data` problem that administration shows with the other problems of the Cloud_Connection (Requirement 4, criterion 7; decisions item 18; design choices 4 and 9). The problem text names Resource Graph and the error code only. The record disappears with the first successful full read in which Resource Graph answers, and the Generic_Resources then move to their zones. Any other Resource Graph error fails the retrieval as any other read error of its class does.
- **A resource reported as something else.** `classifyFallbackResources` drops a resource that any reader reports as an entity, Component, or Link, compared without case on Azure (design choice 10), and a resource whose provider type the Cloud_Connection excludes, so no resource appears twice and the excluded types are left out (hall-model Requirement 9, criteria 29 and 31; decisions item 14).
- **A Generic_Resource with no health status.** It has no input Health_Signal, so the Health_Aggregator assigns it Unknown, and the opt-out keeps it out of its Rack's Health_State (Requirement 3, criteria 5 and 6). This is the normal case for both real providers, not an error.
- **A simulation count out of range.** The registry aborts startup and names the Extension, the count, and the range (hall-model Requirement 1, criterion 28).
- **A disabled Generic_Extension.** The registry holds only enabled declarations, so `providerSupportsFor` (`adapters/provider-support.ts`) collects no Provider_Support of the Generic_Extension and no resource list is read, and `providerCapabilitySet` gives no `generic-resources` feature. `generateWorld` runs no generator of it, finds no fallback kind among the enabled declarations, and reports no fallback resource. The Inventory therefore holds no Generic_Resource (Requirement 8, criterion 2; hall-model Requirement 9, criterion 11), and nothing has to be dropped.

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
| 6 | backend, `test/generic-extension.disable.property.test.ts` | hall-model's Property 33 setup for the Generic_Extension: the same Inventory, Layout_Definition, and Previous_Layout mapped with the Generic module enabled and disabled, reusing hall-model's inventory, layout-definition, and previous-layout arbitraries (`test/support/arb/`) |

The extension package's helpers, such as the stub random source and the `ProviderResource` arbitraries, sit in `packages/extension-generic/test/support/`. The determinism of the generated data is hall-model's Property 1; Property 4 adds that the generator draws nothing, which makes the Generic part of that property hold by construction.

### Unit and example tests

In `@rackwalk/extension-generic`:
- the declaration: name `Generic`, `enabledByDefault`, the feature `generic-resources`, the fallback kind, the empty Component, Link, Association, Operation, setting, and Topology lists and no View_Layer (Requirement 1); the Equipment_Kind height, Rack_Kind, `noDataOptOut`, and default row placement, and the Generic_Rack slot count and `last` position (Requirement 2); the two fields with their labels, types, and display and search marks (Requirement 2, criterion 6; Requirement 5, criteria 4 and 5); the three default Health_Rules in order (Requirement 3); the appearance identifiers (Requirement 5, criterion 1); the counts and the fault (Requirement 6, criterion 1);
- the three conditions on `ok`, `warning`, `fault`, another value, and none;
- the generator example of Requirement 6, criterion 6 (20,000 resources in one Data_Hall).

In `@rackwalk/backend`:
- the registry with the default modules: the Generic_Extension enabled without a setting and disabled by `enabled: false` (Requirement 1, criterion 2); the AWS and Azure Capability_Sets include `generic-resources` (Requirement 4, criteria 1 and 5);
- `AwsClient.listResources` with the mock SDK: aggregator mode; per-Region mode without an aggregator; aggregator refused with fallback; one Region refused with `UnauthorizedException` and the others read; Regions without an index reported incomplete and Regions with a local index not; `MaxResults: 500` on every `ListResources` request and paging until no `NextToken`; tags read from the `tags` property;
- `classifyReadError`: `AccessDeniedException` and `UnauthorizedException` from Resource Explorer are refused reads, the same codes from EC2 stay provider errors, `UnauthorizedOperation` from EC2 stays refused, `ThrottlingException` is a rate-limit response for both services, and problem texts name the service and hold no SDK message (`AWS_MOCK_SECRET` absent);
- `AzureClient.listResources` with fake APIs: zones from the Resource Graph map by lower-cased id and `zonesUnavailable: false`; a Resource Graph `AuthorizationFailed` gives every resource without zones and `zonesUnavailable: true` and does not reject; a Resource Graph 401 or 429 rejects as an authentication error or a rate-limit response; a Resource Manager `AuthorizationFailed` a refused read, with no Resource Graph query made;
- `classifyFallbackResources` with `caseInsensitiveProviderIds`: a listing whose id differs from a reported VM's id only in case is dropped, two listings that differ only in case give one entity, and the exact mode is unchanged;
- `ProductionAdapter`: two Regions without an index give two `incomplete-data` records; a reader's records and a refused reader's records combine as design choice 4 states; on Azure, a refused Resource Graph query gives an `ok` retrieval with one `incomplete-data` record of kind Generic_Resource, without a Region, and with the zones text, while a refused Resource Manager list gives one record with the refused-read text and no zones record; the source of each kept fallback resource is found (a `readOne` of a Generic_Resource re-runs its reader and finds it);
- the fault pool: a Generic_Resource without a status is never faulted while faults run, and one with a status is (design choice 6).

In `@rackwalk/client`:
- `equipmentInstance` with a `field` label: a string, a number, a list, an absent value (falls back to `text`), a value longer than `maxLength` with `keep: "start"` and `keep: "end"`, the em height above 16 code points, and characters outside the atlas;
- `GENERIC_CLIENT_PART` with `COMPUTE_CLIENT_PART`: no conflict, the `generic-rack` look differs from Host_Rack, VM_Rack, and the plain cell, and the `generic-unit` marker and label resolve (Requirement 5, criteria 1 to 3).

### Changes to existing tests

- The mock SDK (`test/support/mock-aws-client.ts`) and the Azure fake APIs implement the new interfaces, with the defaults described under "The backend provider clients", so existing Production_Adapter tests see no Generic_Resource and no new record. Tests that assert an exact Capability_Set for AWS or Azure under `EXTENSION_MODULES` gain `generic-resources`.
- Tests that start the backend with `EXTENSION_MODULES` and a simulated Cloud_Connection now also get the default Generic_Resources (20 per Availability_Zone and 10 per Data_Hall), so tests that assert exact entity, Equipment, Rack, or Row counts under the default modules, `example.smoke.test.ts` among the candidates, must be checked and updated. The task runs the whole suite to find them.
- The fault-pool refinement (design choice 6): in `schedule.test.ts`, "sets the declared values, three in ten Critical, spread over the kinds by count" computes each kind's expected share from every item of the kind, uncabled Fixture_Ports included, and `faultableCount` counts every fallback resource; both must count only the items in the refined pool. In `fault-recovery.property.test.ts`, the regression case pinned to seed 0 ("checks the inputs where a migration moves a VM off the faulted Component's Host") expects the first fault on port 0 of Host 0; where that port reports no fault signal, the slot now draws another item, so the task re-runs the case and re-pins it to a seed and settings that give the scenario again. The sampling test pinned to seed 10,009 still expects faults of every fault kind; the task confirms it. With the fixture data, no pooled item reports only part of its fault's signals, so the added-signal branch of `applyFault` and `restoreSignals` is no longer reached by Property 4; the branch stays, and the task adds an example test that faults an item reporting one of two fault signals. `determinism.property.test.ts` asserts reproducibility, not pinned values, and needs no change. No other simulated test pins which item a fault lands on.

### Integration tests (few, representative, in `@rackwalk/backend/test/`)

- **AWS and Azure resource reads:** a Production_Adapter read through the registrations with the mock SDKs, whose lists hold resources that overlap reported VMs (on Azure in another casing) and resources of an excluded type; the overlapping and excluded resources are dropped, the rest become Generic_Resources with the mapped fields, an AWS Region without an index produces an `incomplete-data` record naming the Cloud_Connection and the Region, and Azure with an answering Resource Graph produces none (Requirement 4, criteria 2 and 6).
- **Azure without zones:** the Inventory_Service with the Azure registration and a fake Resource Graph that refuses the query: every listed resource is still a Generic_Resource, zonal resources included, each in the Availability_Zone named after its Region; the Cloud_Connection's recorded problems hold one `incomplete-data` problem of kind Generic_Resource without a Region; the retrieval does not mark the Cloud_Connection Unavailable. A second full read with Resource Graph answering moves the zonal resources to their zones and leaves no such problem (Requirement 4, criterion 7; hall-model design choice 17).
- **Simulated faults:** the Simulated_Adapter with the Generic_Extension enabled, `percentWithoutStatus` 50, and a Fault_Rate: faulted Generic_Resources report `status: warning` or `fault` (Degraded or Critical), no-status Generic_Resources stay Unknown and uncounted, and a fault recovers to the prior Health_Signals (Requirement 6, criterion 5).
- **End to end on the Simulated_Adapter:** the backend with the default modules: Generic_Equipment lands in Generic_Racks that stand last in their Row, resources without a zone land in a Row without an Availability_Zone, a Region holding only Generic_Resources gets a Data_Hall, and a search for `simulated=true` finds a Generic_Resource (Requirement 2; Requirement 4, criterion 4; Requirement 5, criterion 5; hall-model Requirement 2, criterion 10).

### Performance tests (benchmark, not PBT)

The bench harness runs with `RACKWALK_BENCH_PROFILE=generic` (design choice 16): one Data_Hall with 2,000 Hosts, 20,000 VMs, and 20,000 Generic_Resources, with the Compute_Extension and the Generic_Extension as the only enabled Extensions (Requirement 7; decisions item 17). `bench/hall-data.perf.ts` checks the counts in the served state and then measures:
- the Layout-and-state response against the 8 seconds of hall-model Requirement 7, criterion 1 (Requirement 7, criterion 1);
- a 1,000-change State_Sync update (500 VMs, 500 Generic_Resources) to 50 signed-in clients against the 20 seconds of hall-model Requirement 7, criterion 2, and the first full refresh against the 30 seconds of hall-model Requirement 7, criterion 3 (Requirement 7, criterion 2). Such a Data_Hall is outside the compute scale, so the 3- and 5-second bounds of hall-model Requirement 7, criteria 4 to 6 do not apply (decisions item 16).

`bench/client/benchmark-walk.walk.ts` with the same profile measures, on Reference_Hardware, at least 30 frames per second over each 60 seconds of the Benchmark_Walk, a navigable Hall_View within 15 seconds over 50 Mbps, and a 1,000-change update shown within 1 second of receipt (hall-view Requirement 8, criteria 1 to 3; Requirement 7, criterion 3). As decisions item 9 records, no measurement supports the generic scale yet; these runs produce it. The Fallback_View budget (Requirement 7, criterion 4) is deferred with the rest of the fallback-view work.

### Why not property-based everywhere

Declaration contents, the Capability_Set wiring, and the appearance registration are fixed data checked once, so example tests catch a mistake and 100 iterations add nothing. The client reads, the incomplete-data records, the error classification, and the simulated faults test wiring and provider behaviour through mock SDKs, so they are example and integration tests. The timing budgets do not vary with generated input and are measured. The fallback-kind partition and the simulation determinism are hall-model's properties and are not duplicated here.
