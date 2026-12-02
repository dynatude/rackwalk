# Design Document: network-topology

## Overview

The Network_Extension is the first Extension of Rackwalk and the one that the core specs were built to accept. It adds the network of each Data_Hall: the Network_Ports of Hosts and Switches and the Virtual_Interfaces of VMs on the rear of their Equipment, the Switches mounted as Switch_Equipment in Network_Racks, the Network_Cables that run through the Cable_Trays, the Networks to which ports and interfaces belong, and the Connect_Interface and Disconnect_Interface Operations on a VM's Virtual_Interfaces (Requirements 1 to 13). Since the amendment of 2026-12-02 it also stands each subnet and each virtual network of a cloud account in the hall as a Virtual_Switch, with a Virtual_Link from each Virtual_Interface to the Virtual_Switch of its subnet and an uplink Network_Cable from each subnet's Virtual_Switch to that of its virtual network (Requirement 14).

Like the Generic_Extension, the Network_Extension is an `ExtensionModule`: a data `ExtensionDeclaration` plus the code that the declaration names (the Health_Rule condition functions, the simulation generator, and one Provider_Support per Production_Adapter). It lives in a new workspace package `@rackwalk/extension-network`, laid out as `rackwalk-tech.md` fixes for an Extension package, and depends only on `@rackwalk/contract`. The backend lists the module in `EXTENSION_MODULES`, so the Extension_Registry loads it as it loads the Compute_Extension and the Generic_Extension (hall-model design choice 4). The client part (the appearances and the three.js materials) lives in `@rackwalk/client/src/extensions/network/`, beside the Compute and Generic client parts, because an Extension package may not depend on `@rackwalk/client` (hall-view design choice 9; generic-resources design choice 1).

Almost everything this spec needs already exists as a core extension point, enumerated in the spec's Dependencies (items 1 to 22). The core specs load and validate the declaration, generate the simulated data, place Switch_Equipment, compute health with the declared rules, keep the data current through State_Sync, draw the Hall_Items from the registered appearances, offer and submit the Operations, read Topology_Definitions, and present the kinds in the Fallback_View through generic entries. This design states what the Network_Extension's declaration, code, and appearances provide for those points, and the small set of generic changes to shared code that the network feature is the first to need.

The design rests on these decisions:

1. **One Extension module, built like the Compute_Extension and the Generic_Extension.** `@rackwalk/extension-network` exports `networkExtension: ExtensionModule`, and `backend/src/extensions/modules.ts` lists it after `genericExtension`. The declaration declares the kinds, fields, Health_Signals, default Health_Rules, the Port_Error_Threshold setting, the two Operations, the three Capability_Set features, the Topology_Definition entries, the View_Layer, and the simulation definition. It declares no fallback kind, so it never competes with the Generic_Extension's one fallback kind (hall-model Requirement 9, criterion 30).

2. **The health of every kind is pure condition functions over the item's own and related Health_Signals.** The Health_Aggregator evaluates the default Health_Rules of each kind after the configured rules (hall-model Requirement 4, criteria 12 and 13), in declaration order, and takes the first whose condition holds. Each condition is a pure `HealthCondition` reading the item's `own` Health_Signals, its `settings` (the Port_Error_Threshold), and the `related` Health_Signals that the kind's `healthInputs` name (the cabled ports of a Network_Port, the two ports of a Network_Cable, the ports of a Switch, the members of a Network). The conditions of each kind exclude one another, so the order does not change the result and the totality properties (Requirement 6, criterion 17; Requirement 7, criterion 16) hold by construction.

3. **Reads go through the backend's provider clients; the mapping lives in the extension.** A Provider_Support reader never sees a credential; it receives a pre-built client (`ProviderReadContext.client`) and the `ComputeItems` of the already-read VMs. The AWS and Azure Provider_Supports read the account's network interfaces and networks through new `listNetworkInterfaces()` and `listNetworks()` methods on the backend's `AwsClient` and `AzureClient`, and map the SDK-free records the clients return to Virtual_Interfaces, Networks, and Network_Membership by the table of Requirement 5 (generic-resources design choices 2 and 3). Neither supported provider exposes Hosts or Neighbor_Data, so neither reports Network_Ports, Switches, or Network_Cables (Requirement 5, criterion 15); those are for the Simulated_Adapter and for a later Production_Adapter.

4. **The interface Operations are declared Operations whose Provider_Support changes the provider's traffic rules.** Connect_Interface and Disconnect_Interface are ordinary `OperationDecl`s on the Virtual_Interface Component_Kind, so vm-operations offers, confirms, validates, submits, tracks, and reports them with no change (Dependencies item 9). Their Provider_Support `run` and `checkPermission` carry out the requests of the second table of Requirement 8 (the isolation group on AWS primary interfaces and on Azure, the detach on AWS secondary interfaces), under the requesting User's Cloud_Identity, through methods added to `AwsClient` and `AzureClient`.

5. **The Simulated_Adapter generates a leaf-and-spine network from the declaration.** The simulation definition (counts and faults) is data; the generator is code in the module's `simulation`, drawing every choice from the seeded `RandomSource` it receives, so the same seed reproduces the network (hall-model Requirement 1, criterion 6). The fault pool of hall-model turns the declared faults into Degraded and Critical changes at the Fault_Rate (hall-model design choices 11 and 12). The one shared-code change the simulation needs is a generic "the critical fault of a Component takes the far end of its Link down too", for the port-down fault that fails both ports of a cable (Requirement 11, criterion 16).

6. **Cues without colour, drawn by generic client additions.** The network-port link light, the virtual-interface connection cue, and the dashed-when-down Network_Cable are drawn by small generic additions to the client appearance model: a state cue on a Component appearance and a down-dash on a Link appearance, so the Hall_Renderer shows Link_State, Connection_State, and a down cable without colour perception (Requirement 10, criteria 4, 5, and 7).

The amendment of 2026-12-02 (Requirement 14 and the changes it makes to Requirements 1 to 13; decisions items 49 to 64) adds four more decisions:

7. **One pure function derives every Virtual_Switch item.** `deriveVirtualSwitches` in `src/virtual-switches.ts` takes the Networks and Virtual_Interfaces that a reader or the generator has already built, and the relation from each subnet to the virtual network that holds it, and returns the Virtual_Switches, their access ports and uplink ports, the uplink Network_Cables, the Virtual_Links, and the Network_Representation memberships (Requirement 14, criteria 1 to 11). The AWS reader, the Azure reader, and the simulation generator call it on their own output, so the derived items need no provider request (Requirement 5, criterion 21), and the properties of Requirement 14 are tested on the function itself (design choice 15).

8. **Derived items carry a reserved identifier prefix.** Every derived item's provider identifier is `rackwalk-derived:<role>:<source identifier>`, built by `derivedProviderId` in `@rackwalk/contract`. No provider identifier and no Topology_Definition identifier can take the prefix, so the keys that the backend forms from these identifiers never collide with reported or topology items (Requirement 14, criterion 9). The core tells a derived item by its identifier alone, without naming a kind, which the Topology_Definition check (Dependencies, item 26) and the fault pool use (design choices 16, 19, and 23).

9. **Four generic core corrections that the code needs for the amendment.** Reading the code against the amended requirements showed four places where core code would not do what the requirements state once Network_Representation and the virtual switches feature exist: the client relates every member of a group entity under every membership Association_Kind of the group entity's kind, without checking member kinds; Provider_Support coverage counts a reader's kinds toward every feature, so the AWS and Azure readers would also claim network cabling; a simulated Operation can change its target only; and the fault pool would fault the derived ports. Design choices 17 to 20 correct each one in a way that names no kind.

10. **The measurement comes first, and the design does not depend on how decisions item 63 is decided.** The `virtual-switch` bench profile measures the bounds of Requirement 12 at the new network scale (design choice 24). Each option of item 63 would change one part of this design, and no other part depends on that part ("Open Items and Dependencies on Other Specs").

### Scope and non-goals

In scope now: the whole Extension_Declaration (Requirements 1 to 4, 6 to 11); the default Health_Rules and their condition functions (Requirements 6 and 7); the simulation definition and generator, and the interface-operation simulation changes (Requirement 11); the AWS and Azure Provider_Supports, their network reads, and the interface Operations at the provider (Requirements 5 and 8), since vm-operations and administration are built; the client appearances of Requirement 10; the Topology_Definition entries (Requirement 9); the network scale budget measured with the bench harness (Requirement 12); and the pluggability checks (Requirement 13). The property, invariant, and model-based criteria of Requirements 6, 7, 9, 11, and 13 become fast-check correctness properties.

Deferred to the fallback-view build (as generic-resources deferred its 2D part): the Fallback_View entries for Switch_Equipment, Network_Ports, Virtual_Interfaces, Network_Cables, and Networks come from fallback-view's generic Extension entries (Dependencies item 8; fallback-view Requirement 3, criteria 14 to 20), so this design states only what the declaration provides for those entries (fields marked for display, search fields, the View_Layer, and the Network_Membership Association_Kind) and does not design the Fallback_View. Requirement 12, criterion 4 (the Fallback_View times at the network scale) is measured once fallback-view is built.

Out of scope by the spec and the product context: creating, deleting, or configuring Networks; any network configuration other than the isolation group that Disconnect_Interface applies and Connect_Interface removes; remote console; bulk operations.

In scope for the amendment of 2026-12-02: the virtual switches feature and the new kinds, field, and Health_Rules in the declaration (Requirement 1, criteria 3 and 8; Requirement 2, criterion 9; Requirement 4, criteria 13 to 15; Requirement 6, criteria 17 to 21; Requirement 10, criteria 1 and 16); the derivation and its use by the AWS and Azure Provider_Supports (Requirement 5, criteria 15, 17, 20, and 21, and the new rows of the Requirement 5 table; Requirement 14); the subnet-to-virtual-network relation in `ProviderNetwork`; the rejection of Topology_Definition entries that name derived items (Requirement 9, criteria 7 to 9; Dependencies, item 26); the Virtual_Switch marker and the virtual-link appearance (Requirement 10, criteria 12 to 14; Dependencies, item 25); the simulated subnets and virtual networks (Requirement 11, criteria 1, 15, 19, 21 to 23, and 25 to 29); and the `virtual-switch` bench profile (Requirement 12, criterion 5). Requirement 10, criterion 15, the control in the details of a Virtual_Switch's Switch_Equipment that selects its Network, waits for hall-view to extend its criteria on the details of Equipment (Dependencies, item 23); this design states only the data the client already has for it. The polished face of a Virtual_Switch belongs to hall-polish, the scale target to hall-model (Dependencies, item 24), and the choice of decisions item 63 to the user.

### Changes to shared code

The Network_Extension needs the following changes outside its own package. Each is stated so that it serves any Extension, kind, or provider, and none names the Network_Extension, so the Extension takes effect only through its declaration, its Provider_Supports, its appearances, and core extension points (Requirement 13, criterion 2).

| Where | Change | Why it is generic | Design choice |
|---|---|---|---|
| `@rackwalk/contract` | `ProviderNetworkInterface`, `ProviderNetwork`, `AwsNetworkReadClient`, `AzureNetworkReadClient`: SDK-free records of a listed network interface and network, and the two read-client interfaces that list them | Any Extension with an interface/network reader types its readers against them without importing the backend | 7 |
| `@rackwalk/contract` | `SimulationFaultDecl.criticalSpreadsAlong?: KindName[]`: a Component kind whose critical fault also sets its values on the Components that a Link of the named Link_Kinds connects to the faulted Component, and recovery restores them all | Any Extension whose Component failure takes the far end of a Link down (a port failing a cable) uses it | 8 |
| `@rackwalk/contract` | `NonDisruptiveOperationParts.impactStatement?: string` (optional): a non-disruptive Operation may declare an impact statement | Any Extension may declare a statement that is kept and validated though no dialog shows it, so the declaration stays complete if the Operation becomes disruptive | 9 |
| `AwsClient` / `AzureClient` (backend) | `listNetworkInterfaces()` and `listNetworks()`; the interface-operation methods (record and replace security groups / detach on AWS; record and replace the network security group on Azure; create the isolation group; tag the record) and their permission dry-runs / `Permissions - List` | Any Extension's AWS or Azure reader or Operation uses the clients; the classification stays per service | 10, 11 |
| Simulated_Adapter fault pool (backend) | Applies and recovers `criticalSpreadsAlong`: a critical fault of a Component also sets the critical values on the Components a named Link connects to it, and recovery restores every touched item (amends hall-model design choice 12, as generic-resources design choice 6 did) | A Link-failure fault is a shape any Extension with Links and Components can declare | 8 |
| Appearance model (client) | `ComponentAppearance` gains an optional `stateCue` (a field of the Component and a symbol per value, drawn beside the Health_State icon); `LinkAppearance` gains an optional `downField` and value that dash the Link when a connected Component reports that value | Any Extension's Component or Link appearance can show a state cue or a dashed condition | 12 |
| Bench harness (backend `bench/`) | `scale-hall.ts` gains a `network` profile beside `fixture` and `generic` | A third Data_Hall at a scale target, built from the same machinery | 14 |
| Build wiring | New package, tsconfig references, backend dependency, `EXTENSION_MODULES`, the client bootstrap | Follows `rackwalk-tech.md` | 1 |

The amendment of 2026-12-02 adds these changes outside the package. Each names no kind of the Network_Extension.

| Where | Change | Why it is generic | Design choice |
|---|---|---|---|
| `@rackwalk/contract`, `provider-resource.ts` | `ProviderNetwork.virtualNetworkId?: ProviderId`: for a subnet, the virtual network that holds it, as the provider reports it | Any reader of subnets gives the relation it already reads | 15 |
| Backend `adapters/aws/client.ts`, `adapters/azure/client.ts` | `awsSubnetNetworkOf` sets `virtualNetworkId` from the subnet's `VpcId` and `OwnerId`; `azureProviderNetworks` sets it to the listing virtual network's id. No new request | The mapping of reads that both clients already make | 15 |
| `@rackwalk/contract`, new `derived-ids.ts` | `DERIVED_ID_PREFIX`, `derivedProviderId(role, sourceId)`, `isDerivedProviderId(id)` | Any Extension whose Cloud_Adapters derive items from other items uses the same prefix, and the core recognises them without a kind | 16 |
| `@rackwalk/contract`, `extension.ts`; backend `adapters/provider-support.ts` | `ProviderKindReader.features?: FeatureId[]`: where given, the reader's kinds count toward the coverage of the listed features only (`coversFeature`) | Any Extension whose features share kinds can keep a reader from claiming a feature it does not serve | 17 |
| `@rackwalk/contract`, `extension.ts`; backend `adapters/simulated/simulated-operations.ts` and the world | `SimulatedOperationChange.applyRelated?(target)`: changes to other items, by provider identifier, that a successful simulated Operation also makes, each sent as its own Change_Event | Any Extension whose Operation changes an item that mirrors the target | 18 |
| Backend `adapters/simulated/schedule.ts` (fault pool) | The fault pool never picks, and never spreads a fault to, an item whose provider identifier `isDerivedProviderId` accepts (amends hall-model design choice 12, as design choice 8 did) | A derived item mirrors other items, so a fault on it would show a failure that no reported item has | 19 |
| `@rackwalk/contract`, `extension.ts`; backend `extensions/registry.ts`; client `selection/associations.ts` | `AssociationKindPublic.memberRecordKinds?: KindName[]`; the client relates and lists, under each membership Association_Kind, only the members whose record kind it lists | Any two membership Association_Kinds over one group entity kind stay apart, as hall-model Requirement 9, criteria 21 and 24 state | 20 |
| Client `render-model/appearances.ts`, `face-furniture.ts`, `equipment-instances.ts`, `overlays/legend-model.ts` | `EquipmentAppearance.markerVariants?` and `markerOf(appearance, fields)`; the face layout reserves the widest marker of all variants; the Legend lists each variant (Dependencies, item 25) | Any Equipment appearance can choose its face marker by a field value, as `ShapeVariant` chooses shape features | 21 |
| Client `render-model/appearances.ts`, `link-instances.ts`, the Link shader, `overlays/legend-model.ts` | `LinkAppearance.beads?: { spacing; radius }`: round beads along the Link's line, lit only where the line is lit, dropped in the Reduced_Detail_Mode | Any Link appearance can take a line form of its own | 22 |
| Backend `administration/records.ts` and the upload path of `administration-service.ts` | `checkDerivedReferences(file)`: rejects an entry whose identifier is derived or that names a derived item (Dependencies, item 26) | The check reads identifiers only, so it names no kind | 23 |
| Bench harness (backend `bench/`) | The `virtual-switch` profile; `HallScale` counts Virtual_Switches and Virtual_Links; a change group may set several Health_Signals and fields; the `network` and `all` profiles set the two new counts to 0 | A further Data_Hall at a scale, built from the same machinery | 24 |

## Architecture

### Where the pieces live

```mermaid
flowchart TB
  subgraph contract["@rackwalk/contract"]
    PNI[ProviderNetworkInterface<br/>ProviderNetwork<br/>AwsNetworkReadClient<br/>AzureNetworkReadClient]
    SF[SimulationFaultDecl.criticalSpreadsAlong]
    OP[NonDisruptiveOperationParts.impactStatement?]
  end

  subgraph net["@rackwalk/extension-network (new package)"]
    DECL[declaration.ts<br/>ExtensionDeclaration, NETWORK_KINDS]
    HEALTH[health.ts<br/>port/interface/cable/switch/network conditions]
    SIM[simulation.ts<br/>leaf-and-spine generator + operation changes]
    PAWS[provider/aws.ts<br/>interface + network reader, interface Operations]
    PAZ[provider/azure.ts<br/>interface + network reader, interface Operations]
    IDX[index.ts<br/>networkExtension module]
  end

  subgraph backend["@rackwalk/backend"]
    MODS[extensions/modules.ts<br/>EXTENSION_MODULES]
    REG[Extension_Registry]
    AWSC[adapters/aws/client.ts<br/>listNetworkInterfaces, listNetworks, interface ops]
    AZC[adapters/azure/client.ts<br/>listNetworkInterfaces, listNetworks, interface ops]
    PROD[ProductionAdapter<br/>stages, operations]
    SIMAD[Simulated_Adapter<br/>generate + fault pool spread]
  end

  subgraph client["@rackwalk/client"]
    NAPP[extensions/network/appearances.ts]
    NTHREE[extensions/network/three-appearances.ts]
    CI[render-model/component-instances.ts<br/>state cue]
    LI[render-model/link-instances.ts<br/>down dash]
  end

  contract --> net
  IDX --> MODS
  MODS --> REG
  AWSC --> PAWS
  AZC --> PAZ
  PAWS --> PROD
  PAZ --> PROD
  SIM --> SIMAD
  NAPP --> CI
  NAPP --> LI
  NTHREE --> CI
```

The new package depends only on `@rackwalk/contract`. The backend declares `@rackwalk/extension-network` and reuses the AWS and Azure SDK clients that administration built (no new SDK beyond what administration and generic-resources already depend on, because network interfaces, subnets, VPCs, security groups, and network security groups come from the EC2 and ARM SDKs that the compute and resource reads already use). The client registers the network appearances through `buildAppearanceRegistry` and the three.js part through `bootstrap-three.ts`, beside the Compute and Generic parts.

### How the network data reaches a Data_Hall

On the Simulated_Adapter, `generateWorld` runs each enabled Extension's generator after the Compute_Extension's Hosts and VMs are generated, passing the `ComputeItems` (hall-model design "Simulated_Adapter"). The Network_Extension's generator reads the Regions, zones, Hosts, and VMs and returns the Switches, Network_Ports, Virtual_Interfaces, Networks, Network_Cables, and the memberships (as `groupEntities` on each member), which the Inventory_Service keys, validates, places, and makes current like any other Inventory.

On a Production_Adapter, the Network_Extension's reader runs in the second stage of `ProductionAdapter.retrieveInventory`, after the Compute_Extension's VM reader (administration design "ProductionAdapter"). It calls `client.listNetworkInterfaces()` and `client.listNetworks()`, maps each network interface to a Virtual_Interface Component of its VM and each subnet and VPC/virtual network to a Network entity, and reports the memberships of each interface in its subnet and the VPC/virtual network of that subnet (Requirement 5 table). Because both supported providers expose no Hosts, the reader reports no Network_Port, Switch, or Network_Cable; the Capability_Set holds `network-interfaces` and, where the provider carries out the Operations, `interface-operations`, but not `network-cabling` (Requirement 5, criteria 1, 8, 15, and 16).

```mermaid
sequenceDiagram
  participant PA as ProductionAdapter
  participant NR as network reader (extension)
  participant CL as AwsClient / AzureClient
  participant P as provider
  PA->>NR: read({ client: CL, compute })
  NR->>CL: listNetworkInterfaces()
  CL->>P: list the interfaces attached to the account's VMs (+ detached ones with the Rackwalk record)
  P-->>CL: interfaces (mac, ips, connection/isolation state, device index)
  NR->>CL: listNetworks()
  CL->>P: list subnets and VPCs / virtual networks
  P-->>CL: networks
  NR-->>PA: RawExtensionItems { components: Virtual_Interfaces, entities: Networks }
```

### How the Virtual_Switches reach a Data_Hall (amendment of 2026-12-02)

The derivation runs inside each Cloud_Adapter, after the Networks and Virtual_Interfaces are built and before they are reported, so the Inventory_Service receives the derived items as ordinary reported items of the kinds Switch, Network_Port, Network_Cable, and Virtual_Link, with the Network_Representation memberships in each Virtual_Switch's `groupEntities`. The Inventory_Service, the Layout_Mapper, the Health_Aggregator, the State_Sync, and the client treat them as they treat every other item of those kinds.

```mermaid
flowchart LR
  subgraph aws["AWS / Azure reader (one read, no new request)"]
    L1[listNetworkInterfaces] --> VI[virtualInterfaceComponent]
    L2[listNetworks<br/>with virtualNetworkId] --> NE[networkEntity]
    L2 --> VN[virtualNetworksOf]
  end
  subgraph sim["Simulation generator"]
    G1[VLANs, subnets, virtual networks,<br/>Virtual_Interfaces] --> SVN[subnet to virtual network map]
  end
  VI --> D[deriveVirtualSwitches<br/>pure, src/virtual-switches.ts]
  NE --> D
  VN --> D
  G1 --> D
  SVN --> D
  D --> OUT[Virtual_Switches + Network_Representation<br/>access ports + Virtual_Links<br/>uplink ports + uplink Network_Cables]
  OUT --> INV[Inventory_Service<br/>keys, structure rules, memberships]
```

The relation from a subnet to its virtual network travels in `ProviderNetwork.virtualNetworkId`, which both clients fill from reads they already make: on AWS from the `VpcId` and `OwnerId` that `DescribeSubnets` gives for each subnet, as `subnetArnsOf` already does for interfaces; on Azure from the virtual network that `Virtual Networks - List All` lists the subnet under, whose id is also the prefix of the subnet's id (`azureVirtualNetworkIdOf`). The relation does not reach the Inventory as a field: the derivation consumes it and the uplink Network_Cable is its only trace (decisions item 54).

### Health computation

The Health_Aggregator is pure and provider-independent (hall-model design "Health_Aggregator"). For each Network_Port, Virtual_Interface, Network_Cable, Switch, and Network it evaluates the configured Health_Rules of the item's kind, then the Network_Extension's default rules in declaration order, and assigns the first match, recording the reason for a Degraded, Critical, or Unknown state (hall-model Requirement 4, criteria 10 to 13). The related Health_Signals that a condition reads are the own Health_Signals of the Hall_Items that the kind's `healthInputs` name, never their states, so no state depends on itself (hall-model Requirement 4, criteria 17 to 20). The Equipment of a Host, a Switch, or a VM takes the worst of its entity's state and its counted Components' states (Network_Ports and Virtual_Interfaces count; the Network_Port opt-out keeps a no-signal port from forcing Unknown; Network_Cables count toward nothing).

The derived items need no change to any existing rule (decisions item 52). A Virtual_Switch reports `faultStatus` `no-fault`, so `switch-no-fault` rates it Healthy. Its access ports report Up and Up (`port-up`), Down and Down, or Unknown and Down (`port-admin-down`), so every access port is Healthy, and its Switch_Equipment, which counts its Network_Ports, is Healthy too. Its uplink ports are Up and Up without speed, so `cable-healthy` rates the uplink Network_Cable Healthy and `cable-speed-mismatch` never holds. The Virtual_Link has three rules of its own (Requirement 6, criteria 19 to 21), which read the two connected Components, so a faulty or Unknown Virtual_Interface shows on the Virtual_Interface, its VM_Server, and its Virtual_Link, and never on the Virtual_Switch. A Network's member inputs (hall-model Requirement 4, criterion 20) are all its members: the Network_Ports and Virtual_Interfaces through Network_Membership, and its Virtual_Switch through Network_Representation, whose own fault status is therefore an input of the Network (`healthInputs: { members: true }`, no `memberAssociationKinds`; restored by task 15.6). The conditions of Requirement 7, criteria 12 to 14 read only the Network_Ports and Virtual_Interfaces and ignore the Virtual_Switch, so the Switch changes no rule's result; it only gives the Network a recent input, so a subnet or virtual network without Virtual_Interfaces has an input and is Healthy under criterion 15 instead of Unknown (decisions item 54, Requirement 11, criterion 23).

### Design choices

These numbered choices record the points this spec decides. Later text and tasks cite them as "design.md, design choice N"; the numbers are stable.

1. **A package of its own; the client part in the client package.** `@rackwalk/extension-network` holds `src/declaration.ts`, `src/health.ts`, `src/simulation.ts`, `src/provider/aws.ts`, `src/provider/azure.ts`, and `src/index.ts`, depending only on `@rackwalk/contract`. The appearance-registry and three.js interfaces live in `@rackwalk/client`, which an Extension package may not depend on, so the network client part lives in `@rackwalk/client/src/extensions/network/`, beside `extensions/compute/` and `extensions/generic/` (hall-view design choice 9; generic-resources design choice 1). The client restates the appearance identifiers and the field names it needs as constants, as the Compute and Generic client parts restate theirs, so `@rackwalk/client` takes no workspace dependency on the Extension package. Package setup is in "Package setup" below.

2. **Field keys are camelCase, as the Compute and Generic fields are.** `model`, `managementAddress` (Switch); `networkKind`, `vlanId` (Network); `mac`, `speedMbps`, `linkState`, `administrativeState` (Network_Port); `mac`, `ipAddresses`, `connectionState`, `disconnectMethod` (Virtual_Interface); `speedMbps` (Network_Cable). `linkState`, `administrativeState`, and `connectionState` are each both a declared field (for display) and a declared Health_Signal (for the rules), reported with the same value in both places; `speedMbps` is a display field and `speed` is the Network_Port Health_Signal that the cable rule reads. `faultStatus`, `errorRate`, and `speed` are Health_Signals only.

3. **The state values are the shared text that the glossary fixes.** `linkState` is `"Up" | "Down" | "Unknown"`, `administrativeState` is `"Up" | "Down"`, `connectionState` is `"Connected" | "Disconnected" | "Pending" | "Unknown"`, `faultStatus` of a Switch or Network is `"no-fault" | "warning" | "fault"` and of a Virtual_Interface is `"no-fault" | "fault"`, `networkKind` is `"VLAN" | "port group" | "subnet" | "virtual network" | "other"`, and `disconnectMethod` is `"disconnect" | "block" | "detach"`. A `pure-text` MAC form (six lowercase two-digit hex octets, colon-separated) and IP form (IPv4 dotted-decimal without leading zeros, or RFC 5952 IPv6) are produced by the readers and the generator and checked by the Topology_Parser, so one search term matches an address from any source (Requirement 10, criterion 11). The contract exports `NETWORK_STATE` constants that the declaration, the health conditions, the readers, and the simulation share, so no value is spelled twice.

4. **The health conditions read `own`, `settings`, and `related`; the "derived" port rules read the cabled ports.** The Network_Port, Network_Cable, Switch, and Network rules that depend on other Hall_Items read `input.related`, which the Health_Aggregator fills from the kind's `healthInputs`: a Network_Port's related items are the ports its Network_Cables reach (`healthInputs.linkKinds = [Network_Cable]`); a Network_Cable's are its two ports (`connectedComponents`); a Switch's are its own Network_Ports and the ports those ports are cabled to (`componentKinds = [Network_Port]`, `linkKinds = [Network_Cable]`); a Network's are its members (`members`). A Network_Port that reports no `linkState` and has at least one cabled port that reports a `linkState` takes the most severe, by Severity_Order, of the states that the port rules assign to each cabled port's `(linkState, administrativeState)`; because those states are only Critical, Unknown, or Healthy, three mutually exclusive derived rules suffice (design choice 5).

5. **The default Health_Rule order and exclusivity.** Within each kind the condition of every rule excludes the conditions of the others, so the declaration order does not change which rule matches (Requirement 6, criterion 17; Requirement 7, criterion 16). The orders are listed in "The Health_Rule conditions" below. The totality of the combined rules (an item matches exactly one default rule, or is Unknown by the no-data path, and no input value is recorded as unmatched) is tested by the model-based properties and holds because the conditions partition the input space.

6. **The Network_Extension declares no fallback kind and one View_Layer.** `fallbackKind` is absent, so the Generic_Extension keeps the one fallback kind among the enabled Extensions (hall-model Requirement 9, criterion 30). `viewLayer` is `"Network"`; `viewLayersOn` on the client keys it by the Extension name `"Network"` (hall-view design choice 28). While the Network_Extension is disabled and the Generic_Extension is enabled, the virtual network interfaces and networks that a provider reports fall to the fallback kind and appear as Generic_Resources (network-topology decisions item 2; generic-resources decisions item 3), because the Network_Extension reports them only while it is enabled.

7. **Network reads live in the backend provider clients; the mapping lives in the extension.** As generic-resources did for the resource list (design choices 2 and 3), the AWS and Azure network reads are `listNetworkInterfaces()` and `listNetworks()` on `AwsClient` and `AzureClient`, which hold the Cloud_Connection's credentials, the SDK wiring, the pagination, and the error classification. They return the SDK-free `ProviderNetworkInterface[]` and `ProviderNetwork[]` of `@rackwalk/contract`, and the extension's `provider/aws.ts` and `provider/azure.ts` map them to `RawComponent` Virtual_Interfaces and `RawEntity` Networks. The extension imports no SDK. The interfaces the reader types against are `AwsNetworkReadClient` and `AzureNetworkReadClient`, each a `Pick` of the backend client; `class AwsClient implements AwsNetworkReadClient` and `class AzureClient implements AzureNetworkReadClient`, so the compiler checks both.

8. **A critical Component fault can spread along a Link (amends hall-model design choice 12).** Requirement 11, criterion 16 asks that a port-down fault set the `linkState` of a Network_Port **and of each of that port's cabled ports** to Down, so that both Equipment items and the Network_Cable show Critical. The Simulated_Adapter's fault pool sets a declared fault's values on one item (`schedule.ts`). `SimulationFaultDecl` gains an optional `criticalSpreadsAlong?: KindName[]`: when the pool applies the **critical** values of a Component kind's fault, it also applies those values to each Component that a Link of a named Link_Kind connects to the faulted Component, and recovery restores the prior signals of every touched Component, so hall-model Property 4 (fault recovery round trip) still holds. The degraded values never spread, so the cable-speed fault (Requirement 11, criterion 17) lowers one port's speed only and leaves the far port and both Equipment items unchanged (decisions item 32). The rule is generic: any Extension whose Component failure fails a Link declares it. The fault pool still excludes an item that reports none of the signals its fault names (generic-resources design choice 6); every simulated Network_Port reports `linkState` and `speed`, so every one is faultable.

9. **A non-disruptive Operation may declare an impact statement.** The contract's `NonDisruptiveOperationParts` forbids `impactStatement`, but Requirement 8, criterion 3 asks that Connect_Interface declare one, as a template kept for completeness though no Confirmation_Dialog shows it (decisions item 21). `NonDisruptiveOperationParts.impactStatement` becomes an optional field, and the declaration validator parses it when present (for a non-disruptive Operation as for a disruptive one), so Connect_Interface declares its statement and the validator checks its placeholders. vm-operations shows it nowhere, because Connect_Interface is not disruptive (vm-operations Requirement 4, criterion 6).

10. **The AWS Provider_Support reads interfaces and networks and carries out the Operations through the EC2 SDK.** `AwsClient` gains `listNetworkInterfaces()` (EC2 `DescribeNetworkInterfaces`, paged, reporting each interface attached to an instance and each detached interface carrying the Rackwalk record tag of Requirement 8, criterion 17), `listNetworks()` (EC2 `DescribeSubnets` and `DescribeVpcs`), and the interface-operation methods: for a primary interface, record the current security groups as a tag then replace them with the VPC's isolation group (`ModifyNetworkInterfaceAttribute`), and the reverse for Connect; for a secondary interface, record the instance and device index as a tag then `DetachNetworkInterface`, and `AttachNetworkInterface` at the recorded device index for Connect; create the isolation group once per VPC (`CreateSecurityGroup` then `RevokeSecurityGroupEgress` of the default allow-all egress rule, so the group lets no traffic pass) with the User's Cloud_Identity on first use. AWS never detaches a primary interface and detaches a secondary one while the instance is running ([EC2 network interface attachments](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/network-interface-attachments.html); a new security group starts with only an allow-all egress rule, which the isolation group revokes, [EC2 security groups](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/creating-security-group.html); content was rephrased for compliance with licensing restrictions). The permission check dry-runs each request (`DryRun`, `DryRunOperation` Permitted, `UnauthorizedOperation` Refused), covering the change, the tag, and, where the VPC holds no isolation group, its creation (Requirement 8, second table; decisions item 44).

11. **The Azure Provider_Support reads interfaces and networks and carries out the Operations through the ARM SDK.** `AzureClient` gains `listNetworkInterfaces()` (ARM `Network Interfaces - List All`, with each interface's MAC, private and public IPs, and the subnet and virtual network it sits in), `listNetworks()` (ARM `Subnets` and `Virtual Networks`), and the interface-operation methods: record the interface's network security group (or that it has none) as a tag, then put the isolation group in its place, and the reverse for Connect. The isolation group is one network security group per subscription and region whose rules deny all inbound and all outbound traffic, created once with the User's Cloud_Identity on first use; a network security group is associated only within its own region ([Azure network security groups are associated with resources in the same region](https://learn.microsoft.com/en-us/azure/virtual-network/manage-network-security-group); content was rephrased for compliance with licensing restrictions). Azure keeps every interface on the block method; it detaches none from a running VM (decisions item 42). The permission check reads the caller's permitted actions at the interface's scope (`Permissions - List For Resource`) and tests every action the Operation needs (the association change, the tag, and the isolation group's use or creation), as administration's compute permission check does (administration design choice 14).

12. **Cues without colour: a Component state cue and a Link down-dash.** The client appearance model gains two generic optional pieces, both drawn without relying on colour (Requirement 10, criteria 4, 5, and 7):
    - `ComponentAppearance.stateCue?: { field: string; symbols: Record<string, string> }` names a declared field of the Component and a cue symbol for each of its values. `render-model/component-instances.ts` reads the Component's field value and `renderer/component-layer.ts` draws the symbol beside the Health_State icon, from a cue-glyph table whose shapes differ from the Health_State icon shapes (`health-icons.ts`: circle, triangle, cross, diamond). The network-port appearance names `linkState` with distinct symbols for Up, Down, and Unknown, showing the Unknown symbol where the port reports no `linkState`; the virtual-interface appearance names `connectionState` with distinct symbols for Connected, Disconnected, Pending, and Unknown.
    - `LinkAppearance.downField?: { field: string; value: FieldValue }` names a field of the Link's connected Components and a value that dashes the Link. `render-model/link-instances.ts` draws the Link dashed when either connected Network_Port reports `linkState` Down, solid otherwise, combined with the per-Health_State dash pattern that `LINK_HEALTH_PATTERNS` already gives, so each combination of Health_State and dashed-or-solid is a distinct drawing (Requirement 10, criteria 6 and 7), and the dash differs from the highlight rails (hall-view highlight-instances). While the Reduced_Detail_Mode draws Links as simple lines, the down-dash is dropped and the Health_State pattern alone shows (hall-view design choice 16; decisions item 29).

13. **The simulated network is a leaf-and-spine fabric with every port Up.** The generator (`simulation.ts`) places, per Availability_Zone, the configured leaf Switches and, per Data_Hall, the configured spine Switches; gives each Host the configured Network_Ports on different leaf Switches of the Host's zone; cables each leaf Switch to each spine Switch; generates each Switch exactly the ports its cables need; reports every generated port with `linkState` Up, `administrativeState` Up, `errorRate` 0, and `speed` equal to its cable's speed; gives each VM the configured Virtual_Interfaces with `connectionState` Connected; and makes each Virtual_Interface and each Host Network_Port a member of exactly one zone Network, each leaf-switch port cabled to a Host a member of that Host's port's Network, and every other switch port a member of none, so the memberships stay at one per member (Requirement 11, criteria 2 to 15). It is deterministic from the seeded `RandomSource` and reproduces the network (hall-model Requirement 1, criterion 6). The counts, the VLAN identifiers, the MAC and management addresses, and the per-VM IP placement follow Requirement 11, criteria 1, 4, 11, and 12. The disconnect-method percentages (Requirement 11, criterion 24) spread block and detach through the Virtual_Interfaces, the rest `disconnect`. The hide-Hosts setting leaves out Switches, Network_Ports, Network_Cables, and switch memberships and keeps Virtual_Interfaces, Networks, and their memberships (Requirement 11, criterion 15).

14. **The bench harness gains a `network` profile.** `bench/support/scale-hall.ts` gains a `network` profile beside `fixture` and `generic` (hall-view design choice 26; generic-resources design choice 16): modules `[computeExtension, networkExtension]`, one Region of 4 Availability_Zones with 500 Hosts and 5,000 VMs each (the 2,000 Hosts and 20,000 VMs of the scale target), the counts of Requirement 11, criterion 21 (100 leaf Switches per zone, 16 spine Switches, 8 Network_Ports per Host, 4 Virtual_Interfaces per VM, 1,000 Networks per zone), Migration_Rate and Fault_Rate 0, and a round of 1,000 changes (500 Virtual_Interfaces to `connectionState` Disconnected and 500 Network_Ports to `linkState` Down). The expected counts the benchmark checks before it measures are the 416 Switches, 44,800 Network_Ports, 80,000 Virtual_Interfaces, 22,400 Network_Cables, and 4,000 Networks of Requirement 11, criterion 21. Both benchmarks read `RACKWALK_BENCH_PROFILE=network`.

Design choices 15 to 24 were added on 2026-12-02 with the Virtual_Switches and Virtual_Links (Requirement 14; decisions items 49 to 64).

15. **The derivation is one pure function over items that are already built.** `deriveVirtualSwitches(source)` in `@rackwalk/extension-network/src/virtual-switches.ts` receives `{ networks, interfaces, virtualNetworkOf }`: the `RawEntity` Networks and the `RawComponent` Virtual_Interfaces that the caller reports, and a map from each subnet's provider identifier to that of its virtual network. It returns `{ entities, components, links }` and reads nothing else: no client, no clock, no random source. The rules, by Requirement 14:
    - One Virtual_Switch for each Network whose `networkKind` is `subnet` or `virtual network`, and none for `VLAN`, `port group`, or `other` (criteria 1 and 10). It takes the Network's name and Region, `represents` equal to the Network's kind, no `model` and no `managementAddress`, the Health_Signal `faultStatus` `no-fault` (criterion 8), and `groupEntities: [network.providerId]`, which is the Network_Representation membership (criterion 3). Its Availability_Zone is the subnet's where the subnet's Network reports one other than `none`, and `none` for every other subnet and every virtual network (criterion 2).
    - The subnet of a Virtual_Interface is the first of its `groupEntities` that is a Network of kind `subnet` with a Virtual_Switch. Each Virtual_Interface with a subnet gets one access port on that subnet's Virtual_Switch, named after the Virtual_Interface, and one Virtual_Link from the Virtual_Interface to that port (criterion 4). Neither provider nor the simulation reports a Virtual_Interface in two subnets; where a later Cloud_Adapter does, the first one counts, so each Virtual_Interface keeps exactly one Virtual_Link.
    - The access port's `linkState` and `administrativeState`, as both fields and Health_Signals, follow the Virtual_Interface's `connectionState` by the table of criterion 6 (`accessPortValues`, also used by the simulated Operation change of design choice 18): Connected or Pending give Up and Up, Disconnected gives Down and Down, Unknown or no value gives Unknown and Down. No speed, no error rate, no MAC address. The access port and the Virtual_Link stay while the Virtual_Interface is Disconnected (criterion 11).
    - For each subnet whose `virtualNetworkOf` entry names a Network of kind `virtual network` that has a Virtual_Switch, one uplink port on the subnet's Virtual_Switch named after the virtual network, one on the virtual network's Virtual_Switch named after the subnet, both Up and Up without speed (criterion 7), and one Network_Cable between them without `speedMbps` (criterion 5). A subnet whose virtual network is not reported, as for an AWS subnet shared from an account whose VPC the reads do not return, gets no uplink (decisions item 55).
    - Networks and Virtual_Interfaces that repeat a provider identifier count once, the first listing first. The output lists the Virtual_Switches in the order of `networks`, and on each Virtual_Switch the access ports in the order of `interfaces` and then the uplink ports, so the same input always gives the same output; the set of items does not depend on the order of the inputs.
    The access ports and uplink ports are members of no Network, so the Health_States of Networks under Requirement 7, criteria 12 to 15 stay as they were (decisions item 52).

16. **Derived identifiers.** `derivedProviderId(role, sourceId)` returns `rackwalk-derived:${role}:${sourceId}`, where `role` is one of the fixed words below and `sourceId` is the provider identifier of the item it is derived from. Because each role is a fixed word without a colon and the source identifier is the rest, two different (role, source) pairs never give the same identifier.

    | Derived item | Role | Source identifier |
    |---|---|---|
    | Virtual_Switch | `switch` | the Network |
    | Access port | `access-port` | the Virtual_Interface |
    | Virtual_Link | `virtual-link` | the Virtual_Interface |
    | Uplink port on the subnet's Virtual_Switch | `uplink-port-subnet` | the subnet |
    | Uplink port on the virtual network's Virtual_Switch | `uplink-port-vnet` | the subnet |
    | Uplink Network_Cable | `uplink` | the subnet |

    The backend forms the branded `EntityKey`, `ComponentKey`, and `LinkKey` from these identifiers as it forms every key (`${connectionId}:${providerId}`, `core/keys.ts`), so the keys stay the same at every refresh while the source items keep their identifiers (Requirement 14, criterion 9). AWS identifiers start with `arn:`, Azure identifiers with `/subscriptions/`, and simulated identifiers with `sim:`, and design choice 23 rejects a Topology_Definition entry whose identifier starts with the prefix, so no reported or topology item takes a derived key, and the fallback-kind classifier never sees a derived identifier in the provider's resource list. The access port and the Virtual_Link of one Virtual_Interface have the same source identifier and different roles, and since entities, Components, and Links share one key space, the roles keep them apart there too.

17. **A reader can limit the features it serves (corrects the coverage rule for shared kinds).** The virtual switches feature holds Switch, Network_Port, and Network_Cable, which are all the kinds of the network cabling feature (decisions item 50). `coversFeature` (`adapters/provider-support.ts`) counts every reader kind toward every feature, so a reader that reports the derived items would also cover network cabling, and the AWS and Azure Capability_Sets would include `network-cabling` against Requirement 1, criterion 8 and Requirement 5, criteria 8 and 15. `ProviderKindReader` gains `features?: FeatureId[]`: where given, the reader's kinds count only toward the coverage of the listed features. The network readers of both Provider_Supports list `network-interfaces` and `virtual-switches`, and `NETWORK_READER_KINDS` becomes the union of the kinds of those two features: Network_Port, Virtual_Interface, Network, Network_Membership, Switch, Network_Cable, Virtual_Link, and Network_Representation. One reader serves both features, because the derivation needs the interface and network lists that the reader already holds, and a second reader would repeat both list requests (Requirement 5, criterion 21). A reader without `features` covers as before, so the Compute and Generic Provider_Supports are unchanged. The Production_Adapter's `#classify` still records one `IncompleteRead` for each kind of a refused reader, which now also names the derived kinds.

18. **A simulated Operation can change items that mirror its target.** `SimulatedOperationChange.apply` changes the target only, so Requirement 11, criterion 19 (the access port follows the Connection_State that the Operation sets) needs more. `SimulatedOperationChange` gains `applyRelated?(target): SimulatedRelatedChange[]`, each a provider identifier and a `SimulatedItemChange`. On a successful run, `createSimulatedOperations` applies the target's change and then each related change whose item the world reports, each with its own Change_Event one provider order after the previous one; an item that the world does not report is skipped, and a failed run applies none (criterion 20). The Network_Extension's Connect_Interface and Disconnect_Interface return one related change, for `derivedProviderId("access-port", target.providerId)`, with the values of `accessPortValues`. On the Production_Adapters no such step exists: the access port takes its new state at the next full read, and until then the Virtual_Link already shows the result, because its dash follows the Virtual_Interface's own `connectionState` (design choice 22).

19. **The fault pool leaves derived items alone (amends hall-model design choice 12).** The access ports report `linkState`, so the fault pool's rule that every item reporting a faulted signal is a candidate (generic-resources design choice 6) would put a port-down fault on an access port and show a failed link that no interface has (decisions item 61). The fault pool skips every item whose provider identifier `isDerivedProviderId` accepts, both when it picks the faulted item and when it spreads a critical fault along a Link (design choice 8). The uplink ports report no speed, so a cable fault could not show on them anyway. Interface faults still apply to Virtual_Interfaces and so show on the Virtual_Link through its Health_Rules (decisions item 53).

20. **Membership Association_Kinds keep to their member kinds in the client (corrects `resolveAssociations`).** Network_Membership and Network_Representation both have Network as their group entity kind. The backend's `mergeMemberships` already keeps each membership under the Association_Kinds that list the member's kind, but the client's `addGroupMembers` (`selection/associations.ts`) adds every member of a group entity under every membership Association_Kind of the group entity's kind. With both kinds, selecting a Virtual_Interface would list its subnet's Virtual_Switch under Network_Membership, and selecting the Virtual_Switch would list every Virtual_Interface of the subnet under both kinds, which decisions item 54 rules out. The public declaration parts carry, for each membership Association_Kind, `memberRecordKinds`: the Component_Kinds and Link_Kinds it lists, and for each Equipment_Kind it lists the entity kind that the Equipment_Kind represents, because the client's records of Equipment are entity records. `addGroupMembers` adds a member under an Association_Kind only where the member's record kind is in that list, or where the list is absent. The members of a Selected_Group_Entity are grouped the same way, so a selected subnet highlights its Virtual_Interfaces under Network_Membership and its Virtual_Switch under Network_Representation (hall-view Requirement 5, criterion 27). The contract's `membershipPairs`, which no production code calls today, gains the same optional filter so the two stay alike.

21. **A face marker chosen by a field value (Dependencies, item 25).** `EquipmentAppearance` gains `markerVariants?: readonly MarkerVariant[]`, each `{ name, field, values, marker }`, matched as `ShapeVariant` is: the first variant whose `field` holds a text value equal to one of `values` without regard to letter case applies, else the appearance's `marker`. `markerOf(appearance, fields)` resolves it. The face furniture table is built per Equipment_Kind, so `face-furniture.ts` reserves the marker band where the base marker or any variant is on the face and reserves the text extent of the widest marker text among them, as `shapeRects` reserves every variant's shape features. `equipment-instances.ts` draws the marker that `markerOf` gives for the represented entity's fields, beside the existing `shapeFeaturesOf` call. `legend-model.ts` lists each variant as its own face-marker entry with its field condition. Face markers are not fine detail, so the Reduced_Detail_Mode keeps them (hall-polish Requirement 3, criterion 11). The network-switch appearance gains one variant: field `represents`, values `subnet` and `virtual network`, marker `{ pattern: "dashed-port-row-band", weight: "bold", text: "VSW" }`, a band of square port outlines with dashed edges and the letters "VSW" on both faces. It differs from the Switch marker (solid port outlines, "SW"), the VM_Marker (diagonal hatch, "VM"), and the Generic marker (dot grid, "RES") by pattern and by text, without colour (Requirement 10, criterion 12). The network three.js part registers the material of the new pattern.

22. **The virtual-link appearance: beads on the line, dashed while disconnected.** `LinkAppearance` gains `beads?: { spacing: number; radius: number }`: round beads centred on the Link's line every `spacing` metres, `radius` times the ribbon's half width. The link layer passes the spacing as one more segment float (0 for none), and the shader lights a bead only where the line itself is lit, so a dashed Link stays dashed through its beads and each Health_State pattern stays readable. While the Reduced_Detail_Mode is active the beads are dropped with the down-dash, the width, and the tier cue (hall-polish Requirement 8, criterion 11; decisions item 57), and the tooltip still names the Link_Kind. The Legend lists the beads as an entry of the Link_Kind. The `virtual-link` appearance is `{ lineStyle: "virtual-link", downField: { field: "connectionState", value: "Disconnected" }, beads: { spacing: 0.15, radius: 2 } }`: the down-dash comes from the Virtual_Interface end, which is the only end that reports `connectionState`, so a Virtual_Link is dashed exactly while it is down (Requirement 10, criteria 13 and 14). It has no `widthBy` and no `tierCue`. The beads differ from the tier sleeves (flat bands on the flanks every 0.5 m), from the down-dash (gaps), and from the highlight rails (lines beside the Link), so each combination of Health_State, dashed or solid, and Link_Kind is a drawing of its own. The uplink Network_Cables keep the network-cable appearance and, as cables between two Switch_Equipment items, its tier cue (decisions item 55).

23. **Topology_Definition entries cannot name derived items (Dependencies, item 26).** `checkDerivedReferences(file)` in `administration/records.ts` returns one error for each entry whose own identifier `isDerivedProviderId` accepts, each Component entry whose entity identifier it accepts, each Link entry with a Component identifier it accepts, and each membership whose member or Group_Entity identifier it accepts, each naming the entry and the identifier. The upload path runs it beside `checkTopologyReferences` (administration Requirement 5, criterion 9), and a file with any such error is rejected as a whole, as for a missing reference. It reads the file alone, so it needs no Inventory and names no kind. This is the smallest point that closes the gap: the Topology_Parser stays schema-only, and the core rules that Requirement 9 relies on are unchanged. One consequence differs from decisions item 60: a Switch entry with the identifier of a Virtual_Switch is now rejected at upload instead of being superseded. The represents field needs no new check, because a field that a Topology_Definition entry does not list is rejected by the Topology_Parser already (Requirement 9, criterion 8), and neither Virtual_Link nor Network_Representation is listed as an entry (criterion 9).

24. **The `virtual-switch` bench profile.** `bench/support/scale-hall.ts` gains the profile `virtual-switch` (the Virtual_Switch_Profile), beside `fixture`, `generic`, `network`, and `all`: modules `[computeExtension, networkExtension]`, one Region of 4 Availability_Zones with 500 Hosts and 5,000 VMs each, and the counts of Requirement 11, criterion 29 (100 leaf Switches per zone, 16 spine Switches, 8 Network_Ports per Host, 4 Virtual_Interfaces per VM, 1 Network per zone, 16 virtual networks, and 995 subnets per zone). The benchmark checks before it measures the totals of criterion 29: 4,412 Switches, of which 3,996 are Virtual_Switches (16 virtual networks and 3,980 subnets), 132,760 Network_Ports (44,800 physical, 80,000 access ports, and 7,960 uplink ports), 80,000 Virtual_Interfaces, 26,380 Network_Cables (22,400 and 3,980 uplinks), 80,000 Virtual_Links, and 4,000 Networks (4 VLANs, 16 virtual networks, and 3,980 subnets), with 272,000 Network_Membership memberships (each Virtual_Interface in its VLAN, its subnet, and its virtual network, and 16,000 Host ports and 16,000 leaf-switch ports in a VLAN) and 3,996 Network_Representation memberships. `HallScale` gains `virtualSwitches` and `virtualLinks`. Its round of 1,000 changes sets 500 Virtual_Interfaces to `connectionState` Disconnected and the 500 access ports of those interfaces to `linkState` Down and `administrativeState` Down, which is what 500 disconnects cause; a change group therefore takes a list of signal-and-field changes instead of one. Both benchmarks read `RACKWALK_BENCH_PROFILE=virtual-switch` and measure the bounds of Requirement 12, criteria 1 to 3 with the Network_Layer on; the Client_Benchmark reports the average frame rate of the slowest 60 consecutive seconds of the Benchmark_Walk with the Reduced_Detail_Mode inactive and active (Requirement 12, criterion 5; hall-polish Requirement 27). The new counts default to 1 virtual network and 2 subnets, so the `network` and `all` profiles set both to 0 to keep their totals, as Requirement 11, criterion 21 does for `network`. No profile adds the Generic_Extension at the new network scale, because no scale target holds that Data_Hall yet (Dependencies, item 24); one can be added when hall-model raises the scale target.

## Components and Interfaces

### The Extension_Declaration (`@rackwalk/extension-network/src/declaration.ts`)

The declaration is data with no functions, so the registry validates it and tests generate variations. It exports `NETWORK_EXTENSION_NAME = "Network"`, `NETWORK_FEATURES = { interfaces: "network-interfaces", cabling: "network-cabling", operations: "interface-operations" }`, `NETWORK_KINDS` (Switch, Switch_Equipment, Network_Rack, Network, Network_Port, Virtual_Interface, Network_Cable, Network_Membership), `NETWORK_OPERATIONS = { connect: "Connect_Interface", disconnect: "Disconnect_Interface" }`, `NETWORK_FIELDS`, `NETWORK_SETTINGS = { portErrorThreshold: "portErrorThreshold" }`, `NETWORK_SIGNALS`, and `NETWORK_COUNTS`. It states, in the shapes of `@rackwalk/contract`:

- `name: "Network"`, `enabledByDefault: true`, `viewLayer: "Network"`, no `fallbackKind` (Requirement 1, criteria 1, 2, and 7; design choice 6).
- `entityKinds`:
  - **Switch**: fields `model`, `managementAddress` (the latter `searchField`); Health_Signal `faultStatus` (string); `healthInputs: { componentKinds: [Network_Port], linkKinds: [Network_Cable] }` so the rules read the Switch's ports and their cabled ports (Requirement 7, criterion 1).
  - **Network**: fields `networkKind`, `vlanId` (the latter `searchField`); Health_Signal `faultStatus` (string); `healthInputs: { members: true }` (Requirement 7, criterion 8). The Network sets no `memberAssociationKinds`, the generic hall-model field that limits a group entity kind's member inputs to the named membership Association_Kinds (absent meaning all of them), so its Virtual_Switch, a member through Network_Representation, is an input as decisions item 54 states; criteria 12 to 14 ignore it. No Equipment_Kind represents it, so it is a Group_Entity with no place in the Layout (Requirement 2, criterion 2).
- `equipmentKinds`: **Switch_Equipment** `{ entityKind: Switch, height: 1, rackKinds: [Network_Rack], appearanceId: "network-switch" }`, no `rowPlacement` (the default `rows-without-availability-zone`, which places a spine Switch's Equipment in a Row holding no Availability_Zone, Requirement 3, criterion 2; a leaf Switch has an Availability_Zone, so hall-model places it in that zone's Row).
- `rackKinds`: **Network_Rack** `{ declaredSlotCount: 40, equipmentKinds: [Switch_Equipment], position: "last", overviewAppearanceId: "network-rack" }` (Requirement 2, criteria 3 and 4; Requirement 3, criterion 1).
- `componentKinds`:
  - **Network_Port** `{ equipmentKinds: [Host_Server, Switch_Equipment], panelFace: "rear", countsTowardEquipment: true, noDataOptOut: true, appearanceId: "network-port" }`, fields `mac` (search), `speedMbps` (display), `linkState` (display), `administrativeState`; Health_Signals `linkState`, `administrativeState`, `speed`, `errorRate`; `healthInputs: { linkKinds: [Network_Cable] }` (Requirement 4, criteria 1, 2, 3, and 11; Requirement 6, criterion 1).
  - **Virtual_Interface** `{ equipmentKinds: [VM_Server], panelFace: "rear", countsTowardEquipment: true, appearanceId: "virtual-interface" }`, fields `mac` (search), `ipAddresses` (display, search), `connectionState` (display), `disconnectMethod`; Health_Signals `connectionState`, `faultStatus` (Requirement 4, criteria 4, 5, 6, and 12).
- `linkKinds`: **Network_Cable** `{ componentKinds: [Network_Port], route: "overhead-trays", appearanceId: "network-cable" }`, field `speedMbps`, no own Health_Signals, `healthInputs: { connectedComponents: true }` (Requirement 4, criteria 7 and 8; Requirement 6, criterion 12).
- `associationKinds`: **Network_Membership** `{ membershipGroupEntityKind: Network, memberKinds: [Network_Port, Virtual_Interface] }` (Requirement 4, criteria 9 and 10).
- `healthRules`: the default rules of Requirements 6 and 7, in the order listed in "The Health_Rule conditions", each with its `kinds`, its `condition` name, its `result`, and, for the two port error-rate rules, `settings: [portErrorThreshold]`.
- `settings`: `{ name: portErrorThreshold, min: 0, max: 100, default: 0.1 }` (Requirement 6, criterion 8).
- `operations`: Connect_Interface and Disconnect_Interface (below).
- `capabilityFeatures`: `network-interfaces` kinds `[Network_Port, Virtual_Interface, Network, Network_Membership]`; `network-cabling` kinds `[Switch, Network_Port, Network_Cable]`; `interface-operations` kinds `[]` operations `[Connect_Interface, Disconnect_Interface]` (Requirement 1, criteria 3 to 6). Network_Port is in both the interfaces and the cabling feature (decisions item 1).
- `topologyEntries`: Switch (fields `model`, `managementAddress`), Network_Port (fields `mac`, `speedMbps`; `linkState` and `administrativeState` are cloud-adapter-only, so they are omitted from the entry and the Topology_Parser rejects an entry that gives them), Network_Cable (field `speedMbps`), Network_Membership (no fields). Neither Network nor Virtual_Interface is listed, so the parser rejects an entry of those kinds (Requirement 9, criteria 1 to 6).
- `simulation`: the counts and faults below.

The amendment of 2026-12-02 adds to the declaration:

- `NETWORK_FEATURES.virtualSwitches = "virtual-switches"`, with the kinds `[Switch, Network_Port, Network_Cable, Virtual_Link, Network_Representation]` and no Operation (Requirement 1, criteria 3 and 8). Switch, Network_Port, and Network_Cable are now in two features each, as Network_Port already was (decisions items 1 and 50).
- `NETWORK_KINDS.virtualLink = "Virtual_Link"` and `NETWORK_KINDS.networkRepresentation = "Network_Representation"`.
- On the Switch entity kind, the field `represents` (`NETWORK_FIELDS.represents`), `{ label: "Represents", valueType: "string", forDisplay: true }`, with the values `subnet` and `virtual network` of `NETWORK_STATE.networkKind` (Requirement 2, criterion 9; Requirement 10, criterion 16). It is no search field (decisions item 58), and the Switch topology entry does not list it, so the Topology_Parser rejects a Switch entry that gives it (Requirement 9, criterion 8).
- `linkKinds`: **Virtual_Link** `{ componentKinds: [Virtual_Interface, Network_Port], route: "overhead-trays", fields: [], healthSignals: [], healthInputs: { connectedComponents: true }, appearanceId: "virtual-link" }` (Requirement 4, criteria 13 and 14; Requirement 6, criterion 18). The structure rule of hall-model Requirement 9, criterion 16 checks that both ends are of a listed Component_Kind, so it would also accept a Virtual_Link between two Network_Ports. The derivation never reports one and no Topology_Definition can add a Virtual_Link (Requirement 9, criterion 9), so this design adds no stricter rule.
- `associationKinds`: **Network_Representation** `{ membershipGroupEntityKind: Network, memberKinds: [Switch_Equipment] }` (Requirement 4, criterion 15).
- `healthRules`: the three Virtual_Link rules after the Network_Cable rules (see "The Health_Rule conditions").
- `simulation.counts`: `virtualNetworksPerDataHall` and `subnetsPerZone` (see "The simulation definition").
- `topologyEntries`: unchanged. Neither Virtual_Link nor Network_Representation is listed (Requirement 9, criterion 9).

### The Operations (in `declaration.ts`)

Both target the Virtual_Interface Component_Kind. Their validity tables use `stateField: "connectionState"` with `entityState: { field: "powerState", validFrom: ["Running"] }`, so each is valid only while the VM is Running (Requirement 8, criteria 1 and 5):

| Operation | validFrom | expectedResult | pendingValue | disruptive | requiresTypedName | conflictsWith |
|---|---|---|---|---|---|---|
| Connect_Interface | Disconnected | Connected | Pending | false | — | Power_On, Power_Off, Reboot, Suspend, Resume |
| Disconnect_Interface | Connected | Disconnected | Pending | true | false | Power_On, Power_Off, Reboot, Suspend, Resume |

- **Connect_Interface** declares an impact statement (design choice 9), a template with placeholders `{groupEntities}` (the Networks' names), stating that the VM can send and receive traffic through this interface on those Networks once the Operation succeeds (Requirement 8, criterion 3). The VM and interface names are not declared fields, so the template names them in prose ("this VM", "this interface") and the Confirmation_Dialog — which Connect does not open — would otherwise show them from the target and its entity (decisions item 22).
- **Disconnect_Interface** is a Disruptive_Operation with the template placeholders `{target.ipAddresses}`, `{target.disconnectMethod}`, and `{groupEntities}`, stating that the VM stops sending and receiving new traffic through this interface on those Networks until it is connected again, and stating what each disconnect method does: with block a connection already open may continue until it ends or goes idle, and with detach the operating system of the VM sees the interface removed (Requirement 8, criterion 7). Force_Power_Off is not among `conflictsWith`, because vm-operations never lets an Extension Operation block a Force_Power_Off (decisions item 20).

The declaration validator (`extensions/validate-declarations.ts`) already checks that the target kind, state field, entity state field, `conflictsWith`, and impact-statement placeholders are declared (vm-operations design "extensions/validate-declarations.ts"); design choice 9 extends it to parse a non-disruptive Operation's impact statement too.

### The Health_Rule conditions (`src/health.ts`)

The condition functions, named by the declaration's `healthRules`, are pure `HealthCondition`s over `{ own, fields, related, settings }`. Helper predicates read the state values of design choice 3. The orders below are the declaration order; the conditions of each kind are mutually exclusive (design choice 5).

**Network_Port** (Requirement 6, criteria 2 to 7):
1. `port-admin-down` → Healthy: `own.administrativeState === "Down"`.
2. `port-down` → Critical: `own.linkState === "Down" && own.administrativeState === "Up"`.
3. `port-link-unknown` → Unknown: `own.linkState === "Unknown" && own.administrativeState === "Up"`.
4. `port-errors` → Degraded (`settings: [portErrorThreshold]`): `own.linkState === "Up" && own.administrativeState === "Up" && typeof own.errorRate === "number" && own.errorRate > settings.portErrorThreshold`.
5. `port-up` → Healthy: `own.linkState === "Up" && own.administrativeState === "Up"` and (`own.errorRate` absent or `≤ portErrorThreshold`).
6. `port-derived-critical` → Critical: `own.linkState` absent, some cabled port in `related` reports `linkState === "Down" && administrativeState === "Up"`.
7. `port-derived-unknown` → Unknown: `own.linkState` absent, no cabled port down-while-admin-up, and some cabled port reports `linkState === "Unknown" && administrativeState === "Up"`.
8. `port-derived-healthy` → Healthy: `own.linkState` absent, at least one cabled port reports a `linkState`, and none is down-while-admin-up or Unknown-while-admin-up.

Rules 6 to 8 realise "the most severe, by Severity_Order, among the states that criteria 2, 3, 4, and 6 assign to the cabled ports" (Requirement 6, criterion 7): Critical outranks Unknown outranks Healthy, and an admin-down cabled port or an Up cabled port assigns Healthy, so the three rules reproduce the maximum. A port with no `linkState` and no cabled port reporting one matches no rule and is Unknown by the no-data path, and the opt-out keeps it from forcing its Equipment Unknown (Requirement 4, criterion 11; decisions item 27).

**Virtual_Interface** (Requirement 6, criteria 9 to 11):
1. `interface-fault` → Critical: `own.faultStatus === "fault"`.
2. `interface-healthy` → Healthy: `own.faultStatus !== "fault"` and `own.connectionState` in `{Connected, Disconnected, Pending}`.
3. `interface-unknown` → Unknown: `own.faultStatus !== "fault"` and `own.connectionState === "Unknown"`.

**Network_Cable** (Requirement 6, criteria 13 to 16), `related` the two ports:
1. `cable-port-down` → Critical: a connected port is down-while-admin-up.
2. `cable-speed-mismatch` → Degraded: no down-while-admin-up port, and the two ports report different `speed`s.
3. `cable-healthy` → Healthy: no down-while-admin-up port, speeds not different, and (a port reports `administrativeState === "Down"`, or at least one port reports a `linkState` and every reported `linkState` is Up).
4. `cable-unknown` → Unknown: none of 1 to 3 (a catch-all so the kind is total).

**Switch** (Requirement 7, criteria 2 to 7), `related` the Switch's ports and their cabled ports; a reporting port is one reporting a `linkState`:
1. `switch-fault` → Critical: `own.faultStatus === "fault"`.
2. `switch-warning` → Degraded: `own.faultStatus === "warning"`.
3. `switch-no-fault` → Healthy: `own.faultStatus === "no-fault"`.
4. `switch-up` → Healthy: no `own.faultStatus`, some reporting port `linkState === "Up"`.
5. `switch-down` → Critical: no `own.faultStatus`, no reporting port Up, some reporting port down-while-admin-up.
6. `switch-unknown` → Unknown: no `own.faultStatus`, neither 4 nor 5.

**Network** (Requirement 7, criteria 9 to 15), `related` the members; a member is up-or-connected when it is a Network_Port with `linkState === "Up"` or a Virtual_Interface with `connectionState === "Connected"`:
1. `network-fault` → Critical: `own.faultStatus === "fault"`.
2. `network-warning` → Degraded: `own.faultStatus === "warning"`.
3. `network-no-fault` → Healthy: `own.faultStatus === "no-fault"`.
4. `network-critical` → Critical: no `own.faultStatus`, no member up-or-connected, a member Network_Port down-while-admin-up.
5. `network-degraded` → Degraded: no `own.faultStatus`, a member up-or-connected, a member Network_Port down-while-admin-up.
6. `network-unknown` → Unknown: no `own.faultStatus`, no member up-or-connected, no member Network_Port down-while-admin-up, a member reports `linkState === "Unknown"` or `connectionState === "Unknown"`.
7. `network-healthy` → Healthy: no `own.faultStatus`, none of 4 to 6.

**Virtual_Link** (Requirement 6, criteria 18 to 21; added 2026-12-02), `related` the connected Virtual_Interface and Network_Port, told apart by their `kind`:
1. `vlink-critical` → Critical: the related Virtual_Interface reports `faultStatus === "fault"`, or the related Network_Port is down-while-admin-up.
2. `vlink-healthy` → Healthy: a related Virtual_Interface reports `faultStatus !== "fault"` and `connectionState` in `{Connected, Disconnected, Pending}`, and no related Network_Port is down-while-admin-up.
3. `vlink-unknown` → Unknown: neither 1 nor 2 (a catch-all, as `cable-unknown` is).

The condition names are `virtualLinkCritical`, `virtualLinkHealthy`, and `virtualLinkUnknown` in `NETWORK_CONDITIONS`. The port condition of rule 1 never holds with the access-port values of Requirement 14, criterion 6, and keeps the rules right for a later Cloud_Adapter that reports real port states (decisions item 53). A Virtual_Link with no input Health_Signal is Unknown by the no-data path.

### The virtual-switch derivation (`src/virtual-switches.ts`; added 2026-12-02)

The module is pure and imports only `@rackwalk/contract` and `declaration.ts`. It exports:

- `deriveVirtualSwitches(source: VirtualSwitchSource): DerivedNetworkItems`, the rules of design choice 15 with the identifiers of design choice 16.
- `accessPortValues(connectionState)`, the fields and Health_Signals of an access port for a Connection_State (Requirement 14, criterion 6), which the derivation and the simulated Operation change share.
- `UPLINK_PORT_VALUES`, the fields and Health_Signals of an uplink port (Requirement 14, criterion 7).
- `virtualNetworksOf(networks: readonly ProviderNetwork[], idOf?: (id) => ProviderId)`, the map from each subnet with a `virtualNetworkId` to that id, passed through `idOf` so the Azure reader can give ids in the casing of its Networks.

Each Provider_Support reader and the generator append the derived items to their own: `entities` gain the Virtual_Switches, `components` the access ports and uplink ports, and `links` the uplink Network_Cables and the Virtual_Links.

### The simulation definition (`src/simulation.ts`)

The declaration's `simulation.counts` declares the counts of Requirement 11, criterion 1:

| Count name | Default | Range |
|---|---|---|
| `leafSwitchesPerZone` | 2 | 1 to 100 |
| `spineSwitchesPerDataHall` | 2 | 0 to 16 |
| `networkPortsPerHost` | 2 | 0 to 8 |
| `virtualInterfacesPerVm` | 1 | 0 to 8 |
| `networksPerZone` | 4 | 1 to 1,000 |
| `percentBlock` | 0 | 0 to 100 |
| `percentDetach` | 0 | 0 to 100 |

The declaration's `simulation.faults` declares (design choice 8):
- `Network_Port`: `critical: { linkState: "Down" }`, `criticalSpreadsAlong: [Network_Cable]` (a port-down fault takes the cabled ports down too), `degraded: { speed: <reduced> }` (a cable-speed fault that does not spread).
- `Virtual_Interface`: `critical: { faultStatus: "fault" }`.

Switches, Networks, and Network_Cables declare no fault: a Switch and a Network take their state from their ports and members, and a Network_Cable from its ports (Requirement 11, criterion 10; decisions item 32).

The amendment of 2026-12-02 adds two counts (Requirement 11, criterion 1; decisions item 61):

| Count name | Default | Range |
|---|---|---|
| `virtualNetworksPerDataHall` | 1 | 0 to 100 |
| `subnetsPerZone` | 2 | 0 to 1,000 |

The faults stay as declared. The fault pool skips the derived access ports and uplink ports (design choice 19), so the port-down and cable faults fall on the ports of Hosts, leaf Switches, and spine Switches only (Requirement 11, criteria 16 and 17).

The generator (`SimulationGenerator.generate`) receives `{ compute, counts, random }` and returns `{ entities, components, links }`: the Switches (`entities`), the Networks (`entities`), the Network_Ports and Virtual_Interfaces (`components`, each with `groupEntities` for its Network membership), and the Network_Cables (`links`). It draws every identifier, address, and placement from `random` so the same seed reproduces them. `operationChanges` holds Connect_Interface and Disconnect_Interface: each sets the target Virtual_Interface's `connectionState` to Connected or Disconnected and changes nothing else (Requirement 11, criteria 19 and 20). The generator builds (design choice 13):
- Per Region, per Availability_Zone: `leafSwitchesPerZone` leaf Switches (reported with the zone) and `networksPerZone` Networks (`networkKind` VLAN, distinct `vlanId` 1 to 4,094). Per Data_Hall: `spineSwitchesPerDataHall` spine Switches (reported with no single zone). All with `faultStatus` `no-fault` on Switches and no `faultStatus` on Networks.
- Per Host: `networkPortsPerHost` Network_Ports on distinct leaf Switches of the Host's zone (while there are enough), each cabled to one leaf-switch port; per leaf Switch: one cable to each spine Switch; each Switch gets exactly the ports its cables need. Every port reports `linkState` Up, `administrativeState` Up, `errorRate` 0, and `speed` equal to its cable's `speedMbps`.
- Per VM: `virtualInterfacesPerVm` Virtual_Interfaces with `connectionState` Connected, the VM's own IP addresses spread one address per interface, a unique `mac`, and a `disconnectMethod` drawn by the `percentBlock` and `percentDetach` shares, the rest `disconnect`.
- Memberships: each Virtual_Interface and each Host Network_Port a member of one zone Network so the per-Network counts differ by at most one; each leaf-switch port cabled to a Host a member of that Host's port's Network; every other switch port a member of none. A Network with no member is left out (decisions item 31). With hide-Hosts, only Virtual_Interfaces, Networks, and their memberships are generated.

The Simulated_Adapter needs no Provider_Support; it uses this generator and the fault pool (hall-model design "Simulated_Adapter").

The generator also builds, since the amendment of 2026-12-02 (Requirement 11, criteria 15 and 25 to 28):
- Per Data_Hall: `virtualNetworksPerDataHall` Networks of kind `virtual network`, reported with the zone `none`, identifiers `sim:network:vnet:${region}:${index}`, names `${region}-vnet-${index + 1}` (criterion 25).
- Where that count is at least 1, per Availability_Zone: `subnetsPerZone` Networks of kind `subnet`, reported with the zone, identifiers `sim:network:subnet:${region}:${zone}:${index}`, names `${zone}-subnet-${index + 1}`. The subnets of the Data_Hall, zone by zone in the order of `hall.zones` and by index within a zone, go to the virtual networks in turn (`n mod V`), so the subnet counts of any two virtual networks differ by at most one (criterion 26). With no virtual network, no subnet is generated.
- Each Virtual_Interface of a VM in a zone with at least one subnet joins one subnet of that zone by a third `Rotation` (from a new `subnets` fork of the zone's source) and that subnet's virtual network, after its VLAN, so its `groupEntities` are `[vlan, subnet, virtualNetwork]` and the subnet counts of a zone differ by at most one (criterion 27). The VLAN rotation is unchanged, so a VLAN that ends up without members is still left out (criterion 13; decisions item 31), while every subnet and virtual network is kept, with or without members (decisions item 61).
- Last, `deriveVirtualSwitches` over the generated Networks and Virtual_Interfaces, with the subnet-to-virtual-network map of the step above (criterion 28). With hide-Hosts on, the Switches, Network_Ports, and Network_Cables of the fabric are left out as before, and the VLANs, subnets, virtual networks, Virtual_Interfaces, and the derived items are still generated (criterion 15).
- The leaf and spine Switches are generated as before and are no Virtual_Switches: the fabric cables leaf Switches to spine Switches only (criteria 5 to 7; decisions item 61).
- The new forks (`subnets` per zone and `virtual-networks` per Region) depend only on the seed and their labels, so the draws that the earlier counts make, and every item that the earlier counts give, stay the same for a seed (hall-model Requirement 1, criterion 6). The identifiers stay structural, so a Layout_Definition or Previous_Layout that places a Virtual_Switch's Switch_Equipment keeps it in place.

The Connect_Interface and Disconnect_Interface entries of `operationChanges` gain `applyRelated`, which gives the access port's values for the new Connection_State through `accessPortValues` (criterion 19; design choice 18). A target without an access port, such as a Virtual_Interface in a zone without subnets, gets no related change.

### The Provider_Supports (`src/provider/aws.ts`, `src/provider/azure.ts`)

Each holds one reader of kinds `[Virtual_Interface, Network, Network_Membership]` and the two interface-operation entries. The reader calls `client.listNetworkInterfaces()` and `client.listNetworks()` and maps by the table of Requirement 5:

- Each attached network interface, and each detached interface that carries the Rackwalk record (AWS, Requirement 8, criterion 17), becomes one `RawComponent` Virtual_Interface with `entityProviderId` the VM's provider identifier, `fields` `{ mac, ipAddresses, connectionState, disconnectMethod }`, `healthSignals` `[{ connectionState }]` and no `faultStatus` (neither provider reports one, Requirement 5, criterion 19; decisions item 43), and `groupEntities` the identifiers of its subnet Network and its VPC/virtual-network Network.
- `connectionState` is Disconnected where the interface is in the isolation state of the second table (only the isolation group on the interface, or detached and carrying the record), Connected otherwise (Requirement 8, criterion 13).
- `disconnectMethod` is `block` for an Azure interface and an AWS primary interface, `detach` for an AWS secondary interface (Requirement 5, criterion 18; second table).
- Each subnet is a Network of `networkKind` `subnet`, and each VPC or virtual network a Network of `networkKind` `virtual network`; a network interface is a member of both, so selecting either shows the VMs that share it (Requirement 5, criteria 6 and 7; decisions item 43). `vlanId` is set only where the provider reports a VLAN number (neither AWS nor Azure does for these).

The interface-operation entries (`ProviderOperationSupport`) carry out Disconnect_Interface and Connect_Interface through the client methods of design choices 10 and 11, under the operation client the Production_Adapter builds from the User's Cloud_Identity (`ProviderOperationContext.client`; vm-operations `operationClientFor`). `run` records the prior rules before it changes the interface (Requirement 8, criterion 14), creates the isolation group where none exists (criterion 16), and for the detach method keeps reporting a detached interface from the record and fails Connect where the provider refuses the attach (criteria 17 and 18). `checkPermission` returns Permitted only where every request of the Operation is permitted (criterion 11; decisions item 44), through the dry-run (AWS) or the permitted-actions list (Azure). A Connect of a block-method interface with no record returns an error and changes nothing (criterion 15).

Since the amendment of 2026-12-02 each reader also derives the virtual switches items (Requirement 5, criteria 17, 20, and 21; the last rows of the Requirement 5 table):
- The reader declares `kinds: NETWORK_READER_KINDS` (the kinds of `network-interfaces` and `virtual-switches`) and `features: [network-interfaces, virtual-switches]` (design choice 17), so each Provider_Support covers both features and not `network-cabling`.
- After mapping the interfaces and networks as before, the reader calls `deriveVirtualSwitches({ networks, interfaces, virtualNetworkOf: virtualNetworksOf(listed) })` and appends the result. No new request is made and no permission beyond the two lists is needed (criterion 21; decisions item 59).
- AWS: the Virtual_Switch of a subnet stands in the subnet's Availability_Zone, that of a VPC in none; the access port is on the Virtual_Switch of the interface's subnet. The read client gives the VPC of each subnet through `virtualNetworkId`, so a subnet without interfaces also gets its uplink (decisions item 59).
- Azure: `regionWide` keeps every network in no single zone, so every Virtual_Switch stands in a Row that holds no Availability_Zone (Requirement 3). `regionWide` copies the fields it keeps one by one, so it must copy `virtualNetworkId` as well, passed through `networkId` like `subnetId` and `vpcId`; without it no Azure subnet would get an uplink. The subnet of an interface stays that of its primary IP configuration (decisions item 59).
- A refused or failed network read reports nothing, derived items included, and is recorded as before.

### The backend provider clients

`AwsClient` and `AzureClient` (built in administration) gain the network read and interface-operation methods of design choices 10 and 11, keyed off the SDK clients they already hold, with the same error classification: a refused read for lack of permission is recorded and does not fail the retrieval (administration Requirement 2, criterion 25), an authentication error, rate-limit response, or other provider error fails it. No provider message that could carry a credential reaches a record.

### The ProductionAdapter and Simulated_Adapter changes

- `ProductionAdapter` is unchanged in shape: the network reader runs in the second stage with the VMs' `ComputeItems` (administration design "ProductionAdapter"), and the interface Operations join `operations` through the Provider_Support's `operations` entries by name (vm-operations design "adapters/production-adapter.ts"). `operationClientFor` already builds the User's Cloud_Identity client.
- The Simulated_Adapter's fault pool (`adapters/simulated/schedule.ts`) applies and recovers `criticalSpreadsAlong` (design choice 8): when it applies a Component's critical values, it finds the Components that a Link of the named Link_Kinds connects to the faulted Component and applies the same values to them, recording the prior signals of every touched Component for recovery.
- Since 2026-12-02 the fault pool skips derived items when it picks and when it spreads (design choice 19), and `createSimulatedOperations` applies the `applyRelated` changes of a successful Operation after the target's change, each with its own Change_Event (design choice 18). `SimulatedOperationWorld` gains `applyTo(providerId, change): boolean`, which finds the item among the world's entities, Components, and Links by provider identifier.
- `coversFeature` (`adapters/provider-support.ts`) counts a reader's kinds only toward the features its `features` lists, where it lists any (design choice 17). `ProductionAdapter` itself is unchanged: it runs the one network reader in the second stage as before, and `readOne` of a derived item re-runs that reader and selects the item by its identifier.
- The registry's public projection (`extensions/registry.ts`) adds `memberRecordKinds` to each membership Association_Kind (design choice 20).

### The client appearances (`@rackwalk/client/src/extensions/network/`)

`appearances.ts` exports `NETWORK_CLIENT_PART`, a `ClientExtensionPart` for the Extension `"Network"`, with:
- `network-switch` (`EquipmentAppearance`): a Switch_Equipment face style with a shape, pattern, or text cue on front and rear that differs from Host_Servers and VM_Servers without colour (Requirement 10, criterion 2).
- `network-port` (`ComponentAppearance`): a marker style and a `stateCue` over `linkState` with distinct Up, Down, and Unknown symbols, the Unknown symbol where no `linkState` is reported, each differing from the Health_State icon shapes (Requirement 10, criterion 4; design choice 12).
- `virtual-interface` (`ComponentAppearance`): a marker style and a `stateCue` over `connectionState` with distinct Connected, Disconnected, Pending, and Unknown symbols (Requirement 10, criterion 5).
- `network-cable` (`LinkAppearance`): a line style, the per-Health_State dash pattern of `LINK_HEALTH_PATTERNS`, and `downField: { field: "linkState", value: "Down" }` so a down cable is dashed (Requirement 10, criteria 6 and 7).
- `network-rack` (`OverviewAppearance`): an outline and pattern that no other Rack_Kind takes, which the registry's `same-overview-look` check enforces (Requirement 10, criterion 3). Host_Rack is `solid`/`none`, VM_Rack `double`/`none`, Generic_Rack `dashed`/`dots`, the plain cell `dotted`/`none`, so `network-rack` takes a free pair such as `thick`/`cross-hatch`.

`three-appearances.ts` exports `NETWORK_THREE_PART` with the `network-switch` face material, the network-port and virtual-interface marker materials and their cue glyphs, and the network-cable line material. `bootstrap.ts` registers `NETWORK_CLIENT_PART` in `buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART, NETWORK_CLIENT_PART])`, and `bootstrap-three.ts` lists `NETWORK_THREE_PART` after the others. The state-cue resolution lives in `render-model/component-instances.ts` and the down-dash in `render-model/link-instances.ts`, both generic (design choice 12).

Since the amendment of 2026-12-02 the Network client part also has:
- `NETWORK_APPEARANCE_IDS.virtualLink = "virtual-link"` and `NETWORK_CUE_FIELDS.represents = "represents"`.
- On `SWITCH_APPEARANCE`, `markerVariants: [VIRTUAL_SWITCH_MARKER_VARIANT]`, the variant of design choice 21 keyed on `represents` (Requirement 10, criterion 12). The Switch shape features stay the same for both; the polished face of a Virtual_Switch, which hall-polish owns, can key a `ShapeVariant` on the same field.
- `VIRTUAL_LINK_APPEARANCE`, the link appearance of design choice 22, in `link` after `NETWORK_CABLE_APPEARANCE` (Requirement 10, criteria 13 and 14).
- In `three-appearances.ts`, the `dashed-port-row-band` marker material under `markerPatterns`. Link drawing has no per-style material, so `virtual-link` needs no three.js entry: the beads are drawn by the shared Link shader.
- The details of a Virtual_Switch's Switch_Equipment list the Network that the Virtual_Switch stands for once hall-view lists the Group_Entities of an Equipment item's entity in its details, as it does for a Component (Requirement 10, criterion 15; Dependencies, item 23). The client already holds what that needs: the Virtual_Switch entity's `groupEntities` names the Network, and `represents` is a field marked for display. The Network client part adds nothing for it.

### The Topology_Definition check for derived items (added 2026-12-02)

`checkDerivedReferences(file: TopologyDefinitionFile): TopologyFileError[]` in `backend/src/administration/records.ts` (design choice 23) gives one error for each place where the file uses a derived identifier:
- `entities[i].id`, `components[i].id`, or `links[i].id`: the entry claims a derived identifier;
- `components[i].entityId`: the entry adds a Component to a derived entity, such as a Network_Port to a Virtual_Switch;
- `links[i].componentIds[j]`: the entry cables a derived Component, such as an access port or an uplink port;
- `memberships[i].memberId` or `memberships[i].groupEntityId`: the entry names a derived member or group entity.

Each error has the path and a reason that names the entry and the identifier and says that a Cloud_Adapter derives the item, so a Topology_Definition cannot add to it. The upload handler of `administration-service.ts` runs it with `checkTopologyReferences` and rejects the file where either gives an error (administration Requirement 5, criterion 9). It names no kind and reads no Inventory.

### Adding the module to the build

`backend/src/extensions/modules.ts`:

```ts
export const EXTENSION_MODULES: readonly ExtensionModule[] = [
  computeExtension, genericExtension, networkExtension,
];
```

The registry loads it, gates its kinds behind its features, and enables it unless the Backend_Configuration disables it (Requirement 1, criterion 2; hall-model Requirement 9, criteria 1 and 33). It declares no fallback kind, so the Generic_Extension stays the one fallback kind (hall-model Requirement 9, criterion 30).

### Package setup

- `packages/extension-network/package.json`: `"name": "@rackwalk/extension-network"`, `"private": true`, `"type": "module"`, `main`/`types`/`exports`/`files` as in `@rackwalk/extension-generic`, scripts `build`, `typecheck`, `test`, `dependencies: { "@rackwalk/contract": "*" }`, devDependencies `typescript`, `vitest`, `fast-check` at the ranges the other packages use, and `pure-rand` only if the generator forks beyond the injected `RandomSource` (it does not; the tests stub the source), so no `pure-rand`.
- `packages/extension-network/tsconfig.json` and `tsconfig.typecheck.json` as in `@rackwalk/extension-generic`; root `tsconfig.json` and `packages/backend/tsconfig.json` gain a reference to `../extension-network`.
- `packages/backend/package.json`: `"@rackwalk/extension-network": "*"` in `dependencies`; no new SDK, because the EC2 and ARM SDKs are already dependencies.
- No change to `vitest.config.ts` or `biome.json`.

## Data Models

A Switch, a Network, a Network_Port, a Virtual_Interface, and a Network_Cable are ordinary `Entity`, `Component`, and `Link` records of the kinds the declaration declares; hall-model's normalization keys them and stamps their Health_Signal receipt times. The data this spec introduces, all in `@rackwalk/contract`:

```ts
// provider-resource.ts additions (design choice 7)
interface ProviderNetworkInterface {
  id: ProviderId;                 // the network interface's provider id (ENI id / Azure NIC id)
  vmProviderId: ProviderId;       // the VM the interface is attached to, or the recorded VM (detached, AWS)
  mac: string;                    // lowercase colon hex (design choice 3)
  ipAddresses: string[];          // IPv4 dotted-decimal / RFC 5952 IPv6
  connectionState: "Connected" | "Disconnected";
  disconnectMethod: "block" | "detach";
  subnetId: ProviderId;           // the subnet Network it belongs to
  vpcId: ProviderId;              // the VPC / virtual network Network of that subnet
}
interface ProviderNetwork {
  id: ProviderId;
  name: string;
  kind: "subnet" | "virtual network";
  vlanId?: number;                // where the provider reports a VLAN number
}
interface AwsNetworkReadClient {
  listNetworkInterfaces(): Promise<ProviderNetworkInterface[]>;
  listNetworks(): Promise<ProviderNetwork[]>;
}
interface AzureNetworkReadClient {
  listNetworkInterfaces(): Promise<ProviderNetworkInterface[]>;
  listNetworks(): Promise<ProviderNetwork[]>;
}

// extension.ts: SimulationFaultDecl gains (design choice 8)
interface SimulationFaultDecl {
  kind: KindName;
  degraded?: Record<string, FieldValue>;
  critical?: Record<string, FieldValue>;
  /** Link_Kinds along which the critical values also apply to the connected Components (Req 11.16). */
  criticalSpreadsAlong?: KindName[];
}

// extension.ts: NonDisruptiveOperationParts gains (design choice 9)
interface NonDisruptiveOperationParts {
  disruptive: false;
  requiresTypedName?: never;
  /** Kept and validated though no Confirmation_Dialog shows it (Req 8.3; decisions item 21). */
  impactStatement?: string;
}

// client render-model/appearances.ts additions (design choice 12)
interface ComponentAppearance {
  id: string;
  markerStyle: string;
  /** A field of the Component and a cue symbol per value, drawn beside the Health_State icon. */
  stateCue?: { field: string; symbols: Readonly<Record<string, string>> };
}
interface LinkAppearance {
  id: string;
  lineStyle: string;
  /** Dash the Link when a connected Component reports this value of this field. */
  downField?: { field: string; value: FieldValue };
}
```

A simulated or Topology-added Network_Port, Virtual_Interface, and Network_Cable carries exactly the fields and Health_Signals the declaration declares; the normalized `Component` and `Link` records are the shapes hall-model fixes. The Network is an `Entity` of kind Network with no `availabilityZone` where it belongs to a zone's row-less data (a Group_Entity), carrying `faultStatus` only where a provider reports one (none do on AWS or Azure). The Port_Error_Threshold in effect is the Backend_Configuration value for the Network_Extension's setting, else the declared 0.1 (hall-model Requirement 9, criteria 25 to 27).

### Additions of 2026-12-02

A Virtual_Switch is an `Entity` of kind Switch with `fields.represents` and the derived key of design choice 16; its access ports and uplink ports are `Component`s of kind Network_Port; its uplink is a `Link` of kind Network_Cable; each Virtual_Link is a `Link` of kind Virtual_Link whose `endpoints` are the Virtual_Interface and its access port; and each Network_Representation membership is the Network's key in the Virtual_Switch's `groupEntities`. No normalized record gains a field. The new data shapes:

```ts
// @rackwalk/contract, provider-resource.ts (design choice 15)
interface ProviderNetwork {
  // ...the fields above, and:
  /** For a subnet: the virtual network that holds it, as the provider reports it. Absent otherwise. */
  virtualNetworkId?: ProviderId;
}

// @rackwalk/contract, derived-ids.ts (design choice 16)
export const DERIVED_ID_PREFIX = "rackwalk-derived:";
/** `${DERIVED_ID_PREFIX}${role}:${sourceId}`; `role` matches /^[a-z][a-z-]*$/, else RangeError. */
export function derivedProviderId(role: string, sourceId: ProviderId): ProviderId;
export function isDerivedProviderId(id: string): boolean;

// @rackwalk/contract, extension.ts (design choices 17, 18, 20)
interface ProviderKindReader<Client> {
  kinds: KindName[];
  /** Where given, the reader's kinds count toward the coverage of these features only. */
  features?: FeatureId[];
  read(context: ProviderReadContext<Client>): Promise<RawExtensionItems>;
}
interface SimulatedRelatedChange extends SimulatedItemChange {
  /** The provider identifier of the item to change; an item the world does not report is skipped. */
  providerId: ProviderId;
}
interface SimulatedOperationChange {
  operation: OperationName;
  apply(target: SimulatedOperationTarget): SimulatedItemChange;
  /** Changes to other items that a successful run also makes, applied after the target's. */
  applyRelated?(target: SimulatedOperationTarget): SimulatedRelatedChange[];
}
interface AssociationKindPublic {
  name: KindName;
  membershipGroupEntityKind?: KindName;
  /**
   * For a membership Association_Kind: the kinds of the records that may be members, each listed
   * Component_Kind and Link_Kind and, for each listed Equipment_Kind, the entity kind it represents.
   */
  memberRecordKinds?: KindName[];
  features: FeatureId[];
}

// @rackwalk/extension-network, virtual-switches.ts (design choice 15)
interface VirtualSwitchSource {
  /** The Network entities as the caller reports them; other kinds are ignored. */
  readonly networks: readonly RawEntity[];
  /** The Virtual_Interfaces as the caller reports them, with their Network memberships. */
  readonly interfaces: readonly RawComponent[];
  /** Subnet provider identifier to the provider identifier of the virtual network that holds it. */
  readonly virtualNetworkOf: ReadonlyMap<ProviderId, ProviderId>;
}
interface DerivedNetworkItems {
  /** The Virtual_Switches, each with `groupEntities: [its Network]` (Network_Representation). */
  entities: RawEntity[];
  /** The access ports and the uplink ports. */
  components: RawComponent[];
  /** The uplink Network_Cables and the Virtual_Links. */
  links: RawLink[];
}

// @rackwalk/client, render-model/appearances.ts (design choices 21 and 22)
type MarkerPattern = "diagonal-hatch-band" | "dot-grid-band" | "port-row-band" | "dashed-port-row-band";
interface MarkerVariant {
  readonly name: string;
  readonly field: string;
  readonly values: readonly string[];
  readonly marker: FaceMarker;
}
interface EquipmentAppearance {
  // ...the fields above, and:
  /** Variants of `marker` chosen by a field value; the first that matches applies. */
  readonly markerVariants?: readonly MarkerVariant[];
}
interface LinkBeads {
  /** The distance between bead centres along the line, in metres. */
  readonly spacing: number;
  /** The bead radius as a multiple of the ribbon's half width. */
  readonly radius: number;
}
interface LinkAppearance {
  // ...the fields above, and:
  readonly beads?: LinkBeads;
}
```

The declaration's simulation counts gain `virtualNetworksPerDataHall` and `subnetsPerZone`, and `NETWORK_COUNTS` names them. The bench harness's `HallScale` gains `virtualSwitches` (Switches that report `represents`) and `virtualLinks`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The Network_Extension's own code is pure: the Health_Rule conditions, the simulation generator, the operation changes, and the provider mapping. These properties test that code and the core behaviour it drives where the behaviour varies with input. Declaration contents, the Capability_Set wiring, the appearances, the address forms, the interface-operation requests at the provider, and the timing budgets are covered by the example, integration, and benchmark tests of the Testing Strategy. Determinism of the simulated data (hall-model Requirement 1, criterion 6) is hall-model's Property 1; the generator draws only from the seeded `RandomSource` it receives, so Property 7 below asserts the generated shape and determinism holds by construction.

Properties 1, 2, and 4 to 10 were amended on 2026-12-02 to the amended criteria, keeping their numbers; Properties 12 to 20 were added for the amendment.

### Property 1: Network_Port, Virtual_Interface, Network_Cable, and Virtual_Link health is total and single-ruled

*For all* Network_Ports, Virtual_Interfaces, Network_Cables, and Virtual_Links, and all values of their input Health_Signals in which each Network_Port reports both `linkState` and `administrativeState` or no Health_Signal and each Virtual_Interface reports a `connectionState` or no Health_Signal, with no configured Health_Rule for the Network_Extension's kinds, the Health_Aggregator assigns the Health_State of exactly one of the Network_Extension's default rules for the item's kind, which is the state that a direct model of Requirement 6 gives, or Unknown where no input Health_Signal arrived, and records no input Health_Signal value as unmatched.

**Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.9, 6.10, 6.11, 6.13, 6.14, 6.15, 6.16, 6.17, 6.19, 6.20, 6.21**

### Property 2: Switch and Network health is total and single-ruled

*For all* Switches and Networks, and all values of their input Health_Signals in which each Network_Port reports both `linkState` and `administrativeState` or no Health_Signal, each Virtual_Interface reports a `connectionState` or no Health_Signal, and each Network has at most one Switch_Equipment item that belongs to it through Network_Representation, with no configured Health_Rule for the Network_Extension's kinds, the Health_Aggregator assigns the Health_State of exactly one of the Network_Extension's default rules for the item's kind, or Unknown where no input Health_Signal arrived, and records no input Health_Signal value as unmatched.

**Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.10, 7.11, 7.12, 7.13, 7.14, 7.15, 7.16**

### Property 3: The Port_Error_Threshold decides the Degraded boundary

*For all* Network_Ports that report `linkState` Up, `administrativeState` Up, and an `errorRate`, and all Port_Error_Threshold values in range, the Network_Port is Degraded exactly when the `errorRate` is strictly above the threshold in effect and Healthy otherwise.

**Validates: Requirements 6.5, 6.6, 6.8**

### Property 4: The provider mapping follows the Requirement 5 table

*For all* `ProviderNetworkInterface` and `ProviderNetwork` records, the AWS reader and the Azure reader each map every network interface to a Virtual_Interface Component of the interface's VM whose `mac`, `ipAddresses`, `connectionState`, and `disconnectMethod` are the record's, with no `faultStatus`, and whose group memberships are the interface's subnet Network and that subnet's VPC/virtual-network Network; map every subnet to a Network of kind `subnet` and every VPC or virtual network to a Network of kind `virtual network`; and report `connectionState` Disconnected exactly for an interface in the isolation state the second table of Requirement 8 names; and each reader's whole output equals those mapped items together with `deriveVirtualSwitches` of them, with the subnet-to-virtual-network relation of the records' `virtualNetworkId`.

**Validates: Requirements 5.2, 5.6, 5.7, 5.17, 5.18, 5.19, 5.21, 8.13**

### Property 5: The simulation generates the configured leaf-and-spine network

*For all* simulation counts within their ranges and all `compute` inputs of Regions, Availability_Zones, Hosts, and VMs, the generator produces, in each Data_Hall, exactly `leafSwitchesPerZone` leaf Switches per Availability_Zone, `spineSwitchesPerDataHall` spine Switches, `networkPortsPerHost` Network_Ports per Host, `virtualInterfacesPerVm` Virtual_Interfaces per VM, and the non-empty zone Networks up to `networksPerZone`; cables each Host port to a leaf-switch port and each leaf Switch to each spine Switch, generating each Switch exactly the ports its cables need; reports every generated Network_Port with `linkState` Up, `administrativeState` Up, `errorRate` 0, and `speed` equal to its cable's, and every generated Virtual_Interface with `connectionState` Connected; makes each Virtual_Interface and each Host Network_Port a member of exactly one zone Network of kind VLAN with the per-Network counts differing by at most one; and gives the Virtual_Interfaces the disconnect methods block and detach in the configured percentages and the rest `disconnect`.

**Validates: Requirements 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.11, 11.12, 11.13, 11.14, 11.24**

### Property 6: A simulated Connect or Disconnect changes only the Connection_State and the access port

*For all* generated Virtual_Interfaces, applying the Connect_Interface operation change sets the target's `connectionState` to Connected and applying the Disconnect_Interface operation change sets it to Disconnected; the related changes are exactly one change of the target's access port to the values that `accessPortValues` gives for the new Connection_State where the target has an access port, and none otherwise; and neither Operation changes any other field or Health_Signal of the target or of any other generated item.

**Validates: Requirements 11.19, 11.20, 14.6**

### Property 7: Hidden Hosts leave only interfaces, networks, and the derived items

*For all* simulation counts within their ranges with the hide-Hosts setting enabled, the generated data holds, of the Network_Extension's kinds, only Virtual_Interfaces, Networks, the memberships of Virtual_Interfaces in Networks, and the Virtual_Switches, access ports, uplink ports, uplink Network_Cables, Virtual_Links, and Network_Representation memberships that `deriveVirtualSwitches` gives for the generated Networks and Virtual_Interfaces, and no other Switch, Network_Port, or Network_Cable.

**Validates: Requirements 11.15**

### Property 8: The Inventory_Service skips no generated network item

*For all* simulation counts within their ranges and all random seeds, the Inventory_Service skips none of the Network_Ports, Virtual_Interfaces, Network_Cables, Virtual_Links, and Network_Representation memberships that the Simulated_Adapter generates.

**Validates: Requirements 11.22**

### Property 9: A faultless simulated network is Healthy

*For all* simulation counts within their ranges with a Fault_Rate, Read_Failure_Percentage, and Rate_Limit_Rate of 0 and no Authentication_Failure_Period, all random seeds, and all sequences of simulated Connect_Interface and Disconnect_Interface Operations, with no configured Health_Rule for the Network_Extension's kinds, the Health_Aggregator assigns Healthy to every generated Switch, Network_Port, Virtual_Interface, Network_Cable, and Virtual_Link, to every generated Network that has at least one member, and to every generated subnet and virtual network.

**Validates: Requirements 11.23**

### Property 10: Topology_Definitions change no Host, VM, Virtual_Interface, Network, or derived item

*For all* reported Inventories, including derived Virtual_Switch items, and Topology_Definitions in effect, with the Network_Extension the only enabled Extension, the Inventory of each Data_Hall holds the same Hosts, VMs, Virtual_Interfaces, Networks, Virtual_Switches, Virtual_Links, and Network_Representation memberships as with no Topology_Definition in effect.

**Validates: Requirements 9.7**

### Property 11: Disabling the Network_Extension equals a core-only Rackwalk

*For all* data that Cloud_Adapters report, Topology_Definitions in effect, Layout_Definitions, Previous_Layouts, and sequences of VM and Host Operation requests, with the Network_Extension disabled and the Compute_Extension the only enabled Extension, the Layout, the Health_States, the hall data, and the acceptance decisions and Operation_Statuses of those requests equal those of a Rackwalk built from the core specs alone with the same inputs.

**Validates: Requirements 13.1, 13.2**

### Property 12: The derivation follows Requirement 14

*For all* lists of Network entities of every kind, with and without an Availability_Zone, lists of Virtual_Interfaces with any memberships, Connection_States, and fault statuses, and subnet-to-virtual-network relations that point to reported virtual networks, to unreported identifiers, and to Networks of other kinds, `deriveVirtualSwitches` returns exactly the items of a direct model of Requirement 14: one Virtual_Switch for each subnet and each virtual network and none for any other kind, with the Network's name and Region, `represents` equal to the Network's kind, no model and no management address, the fault status no fault, the subnet's Availability_Zone where it has one and none otherwise, and its Network as its one Network_Representation membership; one access port and one Virtual_Link for each Virtual_Interface that is a member of a subnet with a Virtual_Switch, whatever its Connection_State, with the access port's Link_State and Administrative_State as both fields and Health_Signals by the table of criterion 6; and one uplink port pair, Up and Up, and one Network_Cable without speed for each subnet whose virtual network has a Virtual_Switch, and none for any other subnet.

**Validates: Requirements 2.9, 5.21, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.10, 14.11**

### Property 13: Derived identifiers are stable, distinct, and never a provider's

*For all* derivation inputs, every identifier that `deriveVirtualSwitches` gives starts with `DERIVED_ID_PREFIX`, no two derived items share an identifier, and no derived identifier equals the identifier of any input item; and deriving again from the same items in any order, with any changed names, Connection_States, and fault statuses, gives the same set of identifiers for the same Networks, Virtual_Interfaces, and relations.

**Validates: Requirements 14.9**

### Property 14: Virtual_Switches stay Healthy whatever the interfaces do

*For all* derivation inputs with any Connection_State and fault status of each Virtual_Interface, normalized with the Compute and Network modules and every Health_Signal received within the Staleness_Threshold, with no configured Health_Rule, the Health_Aggregator assigns Healthy to every Virtual_Switch, the Switch_Equipment item of every Virtual_Switch, every access port and uplink port, and every Network_Cable between two uplink ports, and a Virtual_Interface that reports a fault or the Connection_State Unknown changes the Health_State of no derived item other than its Virtual_Link.

**Validates: Requirements 14.12, 6.19, 6.20, 6.21**

### Property 15: The simulation generates the configured subnets and virtual networks

*For all* simulation counts within their ranges, with hide-Hosts on or off, and all `compute` inputs, the generator produces in each Data_Hall exactly `virtualNetworksPerDataHall` Networks of kind virtual network in no single Availability_Zone; where that count is at least 1, exactly `subnetsPerZone` Networks of kind subnet in each Availability_Zone, each assigned to one virtual network with the subnet counts of any two virtual networks differing by at most one, and where it is 0, no subnet; makes each Virtual_Interface of a zone with a subnet a member of exactly one subnet of its zone and of that subnet's virtual network besides its VLAN, with the counts of any two subnets of a zone differing by at most one; generates no leaf or spine Switch that reports `represents`; and reports, of the derived kinds, exactly the items that `deriveVirtualSwitches` gives for the generated Networks and Virtual_Interfaces.

**Validates: Requirements 11.25, 11.26, 11.27, 11.28, 2.9**

### Property 16: Faults never touch a derived item

*For all* simulation counts within their ranges, all random seeds, and all Fault_Rates and Fault_Durations, every fault that the fault pool applies, and every Component to which a critical fault spreads, is an item whose provider identifier does not start with `DERIVED_ID_PREFIX`, and every port-down and cable fault falls on a Network_Port of a Host, a leaf Switch, or a spine Switch.

**Validates: Requirements 11.16, 11.17**

### Property 17: A reader counts toward the features it lists only

*For all* declarations, Provider_Supports, and readers, a reader that lists `features` contributes its kinds to the coverage of exactly the listed features, a reader without `features` contributes its kinds to every feature as before, and `providerCapabilitySet` therefore includes a feature exactly where the kinds of the readers that serve it and the Operations of the Provider_Support cover its part of every declaration.

**Validates: Requirements 1.8, 5.15, 5.17, 5.20**

### Property 18: Membership Association_Kinds keep to their member kinds

*For all* displayed states with group entities whose members are of several kinds and declarations with several membership Association_Kinds over one group entity kind, and for every selected Hall_Item or Selected_Group_Entity, `resolveAssociations` lists under each membership Association_Kind only Hall_Items whose record kind that Association_Kind's `memberRecordKinds` lists, and relates a selected member only to members of the same Association_Kind.

**Validates: Requirements 4.15**

### Property 19: The face marker follows the first matching variant

*For all* Equipment appearances with any marker variants and all entity fields, `markerOf` gives the marker of the first variant whose field holds a text value equal to one of its values without regard to letter case, and the appearance's own marker where no variant matches.

**Validates: Requirements 10.12**

### Property 20: Topology_Definition entries that name derived items are rejected

*For all* Topology_Definition files, `checkDerivedReferences` gives one error for each entry identifier, Component entity identifier, Link Component identifier, membership member, and membership Group_Entity whose value starts with `DERIVED_ID_PREFIX`, at that value's path, and no other error, so that a file without derived identifiers passes the check and no Topology_Definition adds a Network_Port or a Network_Cable to a derived item (Dependencies, item 26).

**Validates: Requirements 9.7**

## Error Handling

The Network_Extension adds no error category. It uses the paths that hall-model, administration, and vm-operations built.

- **A refused network read.** Where AWS or Azure refuses `listNetworkInterfaces()` or `listNetworks()` for lack of permission, the client classifies it as a refused read; the Production_Adapter leaves out the network items, completes the retrieval with the VMs, and records one `IncompleteRead` for the refused kind (hall-model design choice 17; administration Requirement 2, criterion 25). An authentication error, rate-limit response, or other provider error fails the retrieval as any other read does. No provider message reaches a record; problem texts name the service and the error code only.
- **A structurally invalid network item.** A reported or Topology-added Network_Port, Virtual_Interface, or Network_Cable that breaks the structure rules — a Component on an entity whose Equipment holds no such Component_Kind, a Network_Cable not between two Network_Ports of one Data_Hall, a Network_Port of a VM, a Network_Cable naming a Virtual_Interface, or a membership naming a non-member kind — is skipped and recorded for Administrators (hall-model Requirement 9, criteria 15, 16, and 24). The Network_Extension declares the member kinds, so a membership of any other kind is skipped (Requirement 4, criterion 10).
- **An interface Operation that cannot be carried out.** A Connect_Interface of a block-method interface whose network interface carries no record returns an error and changes nothing (Requirement 8, criterion 15); a Connect_Interface of a detach-method interface that the provider refuses to attach keeps the record and returns the provider's error (criterion 18); a permission check the provider cannot answer gives Unknown, and the Operation is offered but may fail (Requirement 8, criterion 11; vm-operations error handling). A detached interface of a deleted VM is a Component without an entity, which the Inventory_Service skips and records (decisions item 42).
- **A Network_Port, Virtual_Interface, or Network_Cable with no input Health_Signal.** It is Unknown by the no-data path (hall-model Requirement 4, criterion 9). A Network_Port Unknown only for want of signals does not force its Equipment Unknown (the opt-out, Requirement 4, criterion 11); a Switch or Network takes Unknown through its own no-fault-status rules where its ports or members give no signal (Requirement 7, criteria 7 and 14).
- **A simulation count out of range.** The registry aborts startup and names the Extension, the count, and the range (hall-model Requirement 1, criterion 28).
- **Derived items whose source is missing (added 2026-12-02).** The derivation reports only items whose sources it received: no uplink for a subnet whose virtual network is not reported, no access port or Virtual_Link for a Virtual_Interface without a subnet that has a Virtual_Switch. So no derived Component or Link names a missing item, and nothing is recorded for Administrators at each refresh (decisions item 55).
- **A refused network read with the virtual switches feature.** One reader serves both features, so a refused interface or network list reports none of the derived items either, and the `IncompleteRead`s name every kind of the reader, the derived kinds included (design choice 17).
- **A Capability_Set item removed by the Backend_Configuration.** Where a Cloud_Connection's `capabilityRemovals` take out `network-interfaces` and keep `virtual-switches`, the Inventory_Service keeps the Virtual_Switches and their ports but drops the Virtual_Interfaces, so each Virtual_Link is skipped for a missing Component and recorded (hall-model Requirement 9, criterion 16). This is the core rule working as stated, and an Administrator who removes the first feature should remove the second too; this design adds no check for it.
- **The access port after an Operation on a Production_Adapter.** The read on request of a Virtual_Interface after an interface Operation returns that one item, so the access port shows its new Link_State at the next full read, within one Refresh_Interval. The Virtual_Link's dash follows the Virtual_Interface at once (design choices 18 and 22).
- **A Topology_Definition that names a derived item.** The upload is rejected with one error for each such entry, naming the entry and the identifier (design choice 23).
- **A marker variant or bead appearance that the client does not have.** An older Rackwalk_Client without the variant draws the Switch marker on every Switch_Equipment item, and one without `beads` draws Virtual_Links as plain ribbons; the represents field in tooltips and details and the Link_Kind in the tooltip still tell the items apart.
- **A disabled Network_Extension.** The registry holds only enabled declarations, so no network kind, feature, Provider_Support, appearance, or simulation data takes effect; the Inventory, Layout, and Health_States hold none of the Network_Extension's kinds, and a provider's virtual network interfaces and networks fall to the Generic_Extension's fallback kind where it is enabled (Requirement 13; decisions item 2).

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run`, never in watch mode. `@rackwalk/extension-network` may not depend on `@rackwalk/backend`, so the extension package holds only tests that need no backend, and every test that needs the Health_Aggregator, the Layout_Mapper, the registry, normalization, a client, or the State_Sync lives in `@rackwalk/backend` or `@rackwalk/client`. Build before typecheck and test, since both use the built output of `@rackwalk/contract` and `@rackwalk/extension-network`.

### Property-based tests

Each correctness property is one property-based test, at least 100 iterations, tagged `Feature: network-topology, Property {number}: {property text}`.

| Property | Package and file | What it runs |
|---|---|---|
| 1 | backend, `test/network-extension.health.property.test.ts` | The Health_Aggregator with the Compute and Network modules, over generated Network_Ports, Virtual_Interfaces, Network_Cables, and Virtual_Links with any signal combination, and their cabled or connected Components |
| 2 | backend, `test/network-extension.switch-network-health.property.test.ts` | The Health_Aggregator over generated Switches and Networks with any own fault status and any ports and members |
| 3 | backend, `test/network-extension.port-threshold.property.test.ts` | The Health_Aggregator over Up ports with a generated `errorRate` and a generated Port_Error_Threshold |
| 4 | extension-network, `test/provider-mapping.property.test.ts` | Both readers with a fake client returning generated `ProviderNetworkInterface` and `ProviderNetwork` records (attached and detached, several interfaces per VM, present or absent public IPs, block and detach methods) |
| 5 | extension-network, `src/simulation.generate.property.test.ts` | The generator over generated counts (including 0 per Host, 0 per VM, more Networks than members) and `compute` inputs of several Regions and zones, with a stub random source from `test/support/stub-random.ts` |
| 6 | extension-network, `src/simulation.operation-changes.property.test.ts` | The operation changes over generated Virtual_Interface targets |
| 7 | extension-network, `src/simulation.hidden-hosts.property.test.ts` | The generator with hide-Hosts enabled over generated counts |
| 8 | backend, `test/network-extension.structure.property.test.ts` | `generateWorld` with the Compute and Network modules and the Inventory_Service's structure validation over generated settings and seeds |
| 9 | backend, `test/network-extension.simulated-health.property.test.ts` | `generateWorld`, normalization, and the Health_Aggregator over generated settings with Fault_Rate 0 and seeds, after sequences of simulated Connect and Disconnect |
| 10 | backend, `test/network-extension.topology.property.test.ts` | The Inventory_Service over generated Inventories and Topology_Definitions, reusing administration's topology arbitraries, comparing Hosts, VMs, Virtual_Interfaces, and Networks with and without the Topology_Definition |
| 11 | backend, `test/network-extension.disable.property.test.ts` | hall-model's Property 33 setup for the Network_Extension: the same inputs mapped and decided with the Network module enabled (disabled) and compared against a core-only run, reusing hall-model's inventory, layout-definition, previous-layout, and operation-request arbitraries |
| 12 | extension-network, `src/virtual-switches.derive.property.test.ts` | `deriveVirtualSwitches` over generated `VirtualSwitchSource`s (Networks of all five kinds, with and without zones; interfaces with zero, one, or several memberships and any Connection_State; relations to reported, unreported, and non-virtual-network ids), compared with a model in `test/support/virtual-switch-model.ts` |
| 13 | extension-network, `src/virtual-switches.ids.property.test.ts` | Two derivations from the same identifiers, the second with shuffled inputs and changed names and states; prefix, distinctness, and no overlap with the input identifiers |
| 14 | backend, `test/network-extension.virtual-switch-health.property.test.ts` | Derive, normalize with the Compute and Network modules, and aggregate, over generated sources with any interface states and faults |
| 15 | extension-network, `src/simulation.subnets.property.test.ts` | The generator over generated counts, including 0 virtual networks, 0 subnets, and more subnets than interfaces, and `compute` inputs of several Regions and zones, with hide-Hosts on and off |
| 16 | backend, `test/network-extension.fault-pool.property.test.ts` | `generateWorld` with the Network module and the fault pool over generated settings, seeds, and Fault_Rates, collecting every applied and spread fault |
| 17 | backend, `src/adapters/provider-support.reader-features.property.test.ts` | `coversFeature` and `providerCapabilitySet` over generated declarations and Provider_Supports whose readers list or omit `features` |
| 18 | client, `src/selection/associations.member-kinds.property.test.ts` | `resolveAssociations` over generated displayed states and declarations with two membership Association_Kinds sharing a group entity kind |
| 19 | client, `src/render-model/appearances.marker-variants.property.test.ts` | `markerOf` over generated appearances, variants, and field values, letter case included |
| 20 | backend, `src/administration/records.derived.property.test.ts` | `checkDerivedReferences` over generated Topology_Definition files with derived identifiers placed at random paths |

The extension package's helpers (the stub random source and the `ProviderNetworkInterface`/`ProviderNetwork` arbitraries) sit in `packages/extension-network/test/support/`. The amendment adds there the `VirtualSwitchSource` arbitrary and the model of Requirement 14 (`virtual-switch-model.ts`), and the `ProviderNetwork` arbitrary gains `virtualNetworkId`. The backend tests of Properties 14 and 16 import the derivation from the built `@rackwalk/extension-network`, which the backend already depends on, and the client test of Property 18 keeps its arbitraries in `packages/client/test/support/`. The existing tests of Properties 5 and 7 are updated to the amended text: the VLAN clause of Property 5, and the derived items that Property 7 now allows. The tests whose exact counts assume the earlier defaults, such as the example of Requirement 11, criterion 21, set `virtualNetworksPerDataHall` and `subnetsPerZone` to 0.

### Unit and example tests

In `@rackwalk/extension-network`:
- the declaration: the name, `enabledByDefault`, the View_Layer, no fallback kind (Requirement 1); the three features and their kind and Operation assignments (Requirement 1, criteria 3 to 6); the Switch and Network entity kinds, Switch_Equipment, Network_Rack with slot count 40 and position `last`, and the fields and Health_Signal value sets (Requirement 2); the Component_Kinds with Panel_Face, `countsTowardEquipment`, the Network_Port opt-out, the Link_Kind route, the Network_Membership member kinds, and the disconnect-method values (Requirement 4); the Port_Error_Threshold setting range and default (Requirement 6, criterion 8); the two Operations' validity tables, disruptive flags, conflicts, and impact templates (Requirement 8, criteria 1 to 8); the topology entries and the cloud-adapter-only marks (Requirement 9); the appearance identifiers and the display and search field marks (Requirement 10, criteria 1, 8 to 10); the simulation counts (Requirement 11, criterion 1);
- the health conditions on representative signal combinations, including an admin-down port, a down-while-admin-up port, a derived switch port, a cable with one down port, a switch and a network with and without a fault status;
- the generator example of Requirement 11, criterion 21 (416 Switches, 44,800 Network_Ports, 80,000 Virtual_Interfaces, 22,400 Network_Cables, 4,000 Networks in one Data_Hall);
- the address-form helper on valid and malformed MAC and IP strings (Requirement 10, criterion 11);
- a structural check that the package imports only `@rackwalk/contract` at run time (Requirement 13, criterion 2).
- since 2026-12-02: the four features and the kinds of `virtual-switches` (Requirement 1, criteria 3 and 8); the `represents` field with its display mark and without a search mark or topology entry (Requirement 2, criterion 9; Requirement 10, criterion 16); the Virtual_Link Link_Kind with its route and health inputs and the Network_Representation Association_Kind (Requirement 4, criteria 13 to 15; Requirement 6, criterion 18); the two new counts (Requirement 11, criterion 1); the `virtual-link` appearance identifier (Requirement 10, criterion 1);
- the Virtual_Link conditions on representative cases: a faulty interface, a disconnected interface, a pending one, an Unknown one, and a port down while administratively up;
- `accessPortValues` for each Connection_State and for none, and `derivedProviderId` rejecting a role with a colon;
- each reader with a fake client that counts calls: one `listNetworkInterfaces` and one `listNetworks` per read, whatever the derived output (Requirement 5, criterion 21);
- the generator example of Requirement 11, criterion 29 (4,412 Switches, 3,996 of them Virtual_Switches, 132,760 Network_Ports, 80,000 Virtual_Interfaces, 26,380 Network_Cables, 80,000 Virtual_Links, 4,000 Networks), and that of criterion 21 with the new counts at 0.

In `@rackwalk/backend`:
- the registry with the default modules: the Network_Extension enabled without a setting and disabled by `enabled: false` (Requirement 1, criterion 2); the AWS and Azure Capability_Sets include `network-interfaces` and `interface-operations` and not `network-cabling` (Requirement 5, criteria 1, 8, 15, 16);
- `AwsClient`/`AzureClient` network reads with the mock SDKs: interfaces attached and detached, subnets and VPCs/virtual networks, the isolation-state Connection_State, and a refused read recorded as `incomplete-data`;
- the interface-operation entries with mock SDKs: Disconnect records then replaces the security groups (AWS primary) or network security group (Azure) or detaches (AWS secondary); Connect restores; the isolation group is created on first use; a block-method Connect with no record errors; a detach-method Connect that the provider refuses keeps the record; the permission check is Permitted only when every request is permitted;
- the fault pool: a port-down critical fault sets both the port and its cabled ports Down and recovery restores them, and the cable-speed degraded fault lowers one port's speed only (design choice 8);
- an end-to-end simulated hall: Switch_Equipment in Network_Racks last in their Row, spine Switches in a Row with no Availability_Zone, a search for a MAC or IP finds the port or interface, and turning the Network View_Layer off hides the Components and Links (Requirement 3; Requirement 10).
- since 2026-12-02: the AWS and Azure Capability_Sets with the default modules include `network-interfaces`, `virtual-switches`, and `interface-operations` and not `network-cabling` (Requirement 1, criterion 8; Requirement 5, criteria 15 and 20); `awsSubnetNetworkOf` and `azureProviderNetworks` set `virtualNetworkId`, and the Azure reader keeps it through `regionWide`; the Topology_Parser rejects a Switch entry that gives `represents` and entries of the kinds Virtual_Link and Network_Representation (Requirement 9, criteria 8 and 9); an upload that names a derived identifier is rejected through `checkDerivedReferences`; the registry's public parts carry `memberRecordKinds` with Switch for Network_Representation and Network_Port and Virtual_Interface for Network_Membership; `createSimulatedOperations` applies an `applyRelated` change after the target's, skips one whose item is gone, and applies none on a failure; the end-to-end simulated hall places the Virtual_Switch of each subnet in a Network_Rack of the subnet's zone and that of each virtual network in a Row with no Availability_Zone, and a search for a subnet's name gives the Network and its Virtual_Switch as two results of different kinds (Requirement 10 text; decisions item 58).

In `@rackwalk/client`, since 2026-12-02:
- the network-switch appearance draws the `VSW` marker with the dashed port-row band on a Switch_Equipment item whose Switch reports `represents`, and the `SW` marker otherwise; the face layout reserves room for the wider of the two; the Legend lists both markers and the Virtual_Link beads (Requirement 10, criterion 12; Dependencies, item 25);
- `link-instances.ts` sets the bead spacing for a Virtual_Link and none for a Network_Cable, drops it in the Reduced_Detail_Mode, and dashes a Virtual_Link exactly while its Virtual_Interface reports Disconnected (Requirement 10, criteria 13 and 14); a test compares the TypeScript bead function with its GLSL text, as `linkPatternLit` is compared today;
- selecting a subnet lists its Virtual_Interfaces under Network_Membership and its Virtual_Switch under Network_Representation, and selecting a Virtual_Interface lists no Virtual_Switch under Network_Membership (design choice 20).

In `@rackwalk/client`:
- `NETWORK_CLIENT_PART` with the Compute and Generic parts: no appearance-identifier conflict, the `network-rack` Overview_Map look differs from Host_Rack, VM_Rack, Generic_Rack, and the plain cell, and the network-port and virtual-interface state cues and the network-cable down-dash resolve from a Component's or Link's fields (Requirement 10, criteria 1 to 7);
- `component-instances.ts` with a `stateCue`: the cue symbol for each value and the Unknown symbol where the field is absent;
- `link-instances.ts` with a `downField`: a Link dashed when a connected Component reports the value and solid otherwise, combined with the Health_State pattern.

### Integration tests (few, representative, in `@rackwalk/backend/test/`)

- **AWS and Azure network reads:** a Production_Adapter read through the registrations with the mock SDKs whose lists hold interfaces on reported VMs in subnets and VPCs/virtual networks; the interfaces become Virtual_Interfaces with the mapped fields and the two memberships, the subnets and VPCs become Networks, and a refused network read records an `incomplete-data` problem (Requirement 5).
- **Simulated faults:** the Simulated_Adapter with the Network_Extension and a Fault_Rate: a port-down fault turns both ports, their Network_Cable, and their Equipment Critical and a member Network Degraded or Critical; a cable fault turns only the Network_Cable Degraded; an interface fault turns the Virtual_Interface and its VM_Server Critical; each recovers to the prior state (Requirement 11, criteria 16 to 18).
- **Interface Operations on the Simulated_Adapter:** a Disconnect then a Connect through the Operation_Service move the Virtual_Interface's Connection_State to Disconnected and back and change nothing else, under the requesting User's Cloud_Identity (Requirement 8; Requirement 11, criteria 19 and 20). Since 2026-12-02 the same test checks that the access port follows with its own Change_Event, that the Virtual_Link is dashed while the interface is Disconnected, and that the Virtual_Switch stays Healthy throughout.
- **AWS and Azure virtual switches (added 2026-12-02):** a Production_Adapter read with the mock SDKs whose lists hold a VPC with two subnets, one without interfaces, and an AWS subnet shared from another account whose VPC is not listed; the Data_Hall holds one Virtual_Switch for each subnet and VPC or virtual network, an uplink for each subnet whose VPC is listed and none for the shared one, one Virtual_Link for each interface, and no record for a missing item, and the mock SDKs see no request beyond the existing lists (Requirement 5, criteria 20 and 21; Requirement 14).

### Performance tests (benchmark, not PBT)

The bench harness runs with `RACKWALK_BENCH_PROFILE=network` (design choice 14): one Data_Hall at the network scale of Requirement 11, criterion 21, with the Compute_Extension and the Network_Extension as the only enabled Extensions. `bench/hall-data.perf.ts` checks the counts and measures the Layout-and-state response against the 8 seconds of hall-model Requirement 7, criterion 1, a 1,000-change State_Sync update to 50 clients against the 20 seconds of hall-model Requirement 7, criterion 2, and the first full refresh against the 30 seconds of hall-model Requirement 7, criterion 3 (Requirement 12, criteria 1 and 2; decisions item 47). `bench/client/benchmark-walk.walk.ts` with the same profile and the real network appearances measures, on Reference_Hardware with the Network_Layer on, at least 30 frames per second over the Benchmark_Walk, a navigable Hall_View within 15 seconds, and a 1,000-change update shown within 1 second (Requirement 12, criterion 3; hall-view Requirement 8, criteria 1 to 3). As `rendering-spike.md` records, the spike measured a network-scale fabric (416 Switches, 124,800 Components, 22,400 Links) and met the frame-rate bound, but not with the generic scale added and not on the Reference_Hardware; these runs produce the owed measurements. The Fallback_View budget (Requirement 12, criterion 4) is deferred with the fallback-view work.

Since 2026-12-02 the same two benchmarks also run with `RACKWALK_BENCH_PROFILE=virtual-switch` (design choice 24): one Data_Hall at the new network scale of Requirement 11, criterion 29, with the Compute_Extension and the Network_Extension as the only enabled Extensions. `bench/hall-data.perf.ts` checks the counts of design choice 24 and measures the Layout-and-state response against hall-model Requirement 7, criterion 1, a 1,000-change update (500 disconnects with their 500 access ports) to 50 clients against criterion 2, and the first full refresh against criterion 3 (Requirement 12, criteria 1 and 2). `bench/client/benchmark-walk.walk.ts` measures, with the Network_Layer on, the frame rate over the Benchmark_Walk, the time to a navigable Hall_View, and the time to show the 1,000-change update (Requirement 12, criterion 3), and reports the average of the slowest 60 consecutive seconds with the Reduced_Detail_Mode inactive and active (Requirement 12, criterion 5). The run is meant for the Reference_Hardware; a run on other hardware is reported with its machine, as `rendering-spike.md` reports its runs. What happens when a bound fails is decisions item 63, which stays open ("Open Items and Dependencies on Other Specs").

### Why not property-based everywhere

Declaration contents, the Capability_Set wiring, and the appearance registration are fixed data checked once, so example tests catch a mistake and 100 iterations add nothing. The client appearances and the interface-operation requests test visuals and provider wiring through example and mock-SDK tests. The timing budgets do not vary with generated input and are measured. The determinism of the generated data is hall-model's property and is not duplicated; Property 5 asserts the configured output, which holds because the generator draws only from the seeded source.

## Open Items and Dependencies on Other Specs

This section was added on 2026-12-02 with the Virtual_Switches and Virtual_Links.

### Open: what gives way if a bound fails at the new network scale (decisions item 63)

The user has not decided item 63, and this design picks no option. The order of work is: build the `virtual-switch` profile (design choice 24), run both benchmarks on the Reference_Hardware, record the results in `.kiro/specs/hall-view/rendering-spike.md`, and then bring the results to the user with the options below. The options, as item 63 states them:

- **A. A draw distance for Virtual_Links.** Draw each Virtual_Link only within a set distance of the camera, as Components are drawn. Needs hall-view Requirement 10, criterion 6 and the product context's Choices to Confirm, item 8 changed, for example as a declared option of a Link_Kind.
- **B. Virtual_Links on demand.** Draw the Virtual_Switches and uplinks always and the Virtual_Links only of the Selected_Item or the Selected_Group_Entity. Saves the most, and empties the Cable_Trays of a cloud hall until something is selected.
- **C. Bundled drawing.** Draw the Virtual_Links that share a route as one bundle that splits near its ends. No criterion changes; picking one Virtual_Link in a bundle gets harder.
- **D. One shared access port** (decisions item 51). Removes up to 80,000 Components and no Link.
- **E. A View_Layer of their own.** Needs a core change, or a separate Extension for the Virtual_Switches.
- **F. A lower bound at the new scale,** relying on the offer of the Reduced_Detail_Mode (hall-view Requirement 8, criterion 4).

Item 63 suggests measuring first and then trying C before A, and avoiding B. Each option would change one part of this design, and the rest does not depend on that part:

| Option | The part it would change | Why the rest stays |
|---|---|---|
| A, B, C | The client link layer (`link-instances.ts` and the Link shader), and for A or B a Link_Kind option or a selection filter | The derivation, the declaration, health, and the backend give the same items whether or not they are drawn |
| D | `deriveVirtualSwitches` and the access-port clauses of Properties 6, 12, and 14 | Each Virtual_Link keeps its own identifier and its Health_Rules read its Virtual_Interface; only the port end changes |
| E | The declaration's View_Layer, or a split of the Virtual_Switch kinds into another module | The derivation is a function of its own module and names no View_Layer |
| F | Requirement 12 and the expectation of the benchmark | Nothing in the code |

### Gaps that other specs close

These are recorded in the requirements' Dependencies and in decisions items 49 to 64. This design states only the interface that this spec needs from each:

- **hall-model: the scale target** (Dependencies, item 24; decisions item 64). The hall-model Introduction, Assumption 7, and the Choices to Confirm, item 8 of the product context need the new network scale, so that hall-model Requirement 7, hall-view Requirement 8, fallback-view Requirement 6, and hall-polish Requirement 27 bind such a Data_Hall. Until then Requirement 12 states its own bounds, and the `virtual-switch` profile measures them.
- **hall-view: Group_Entities in the details of Equipment** (Dependencies, item 23). hall-view Requirement 5, criteria 25 and 30 need to cover the details of every Hall_Item, so that the details of a Virtual_Switch's Switch_Equipment list its Network with a control that selects it (Requirement 10, criterion 15). The client data is there: the entity's `groupEntities` and the `represents` field.
- **hall-view and hall-model: membership kinds that share a group entity kind** (design choice 20). The criteria already state the behaviour; the code of `selection/associations.ts` did not follow it. The correction is generic and is listed in "Changes to shared code"; the hall-view design should record it beside its "Selection and associations" section.
- **hall-polish: the face and the Legend** (Dependencies, item 25; decisions item 57). The polished face of a Virtual_Switch can key a `ShapeVariant` on `represents`. The Legend lists the marker variants and the Virtual_Link beads through the generic additions of design choices 21 and 22, built from the registered appearances (hall-polish Requirement 12, criteria 4 and 5).
- **administration: the derived-item check and a setting for empty subnets** (Dependencies, item 26; decisions items 56 and 60). `checkDerivedReferences` closes item 26 with a check that names no kind (design choice 23); the administration design should record it beside criterion 9. A setting to leave out Virtual_Switches of subnets without interfaces, such as those of AWS default VPCs, is not designed here.
- **The shared glossary.** The terms Virtual_Switch, Virtual_Link, Network_Representation, and Virtual_Switch_Profile are in this spec's glossary and not yet in `rackwalk-product.md`.

### Points in the requirements that do not match the code or the files

Reading the code before designing showed these points. Each is handled above, and the first two need a look at the requirements or the decisions:

1. Requirement 12 and decisions item 63 cite a measurement of 2026-12-02 in `.kiro/specs/hall-view/rendering-spike.md` (4.5 frames per second, 2,766 milliseconds, Intel HD Graphics 530). The file in the workspace does not contain that measurement; it holds the earlier spike run only. The figures should be added to the file or the citation corrected.
2. Decisions item 54 relies on Network_Representation keeping the Virtual_Switch out of the Network_Membership relationships. The backend's membership merge does so, but the client relates every member of a group entity under every membership Association_Kind of its kind (design choice 20 corrects it).
3. Requirement 1, criterion 8 keeps the network cabling feature for reported cabling, but the coverage rule of hall-model Requirement 9, criterion 28, as `coversFeature` implements it, would let any reader of the virtual switches kinds cover network cabling too (design choice 17 corrects it).
4. Requirement 11, criterion 19 has a simulated Operation update the access port, but a `SimulatedOperationChange` can change its target only (design choice 18 extends it), and the fault pool would fault access ports (design choice 19 excludes derived items).
5. Requirement 14, criterion 4 gives one access port to each Virtual_Interface that is a member of "a subnet". A Virtual_Interface in two subnets does not occur on AWS, Azure, or the simulation; design choice 15 takes the first subnet.
6. Decisions item 60 says that a Switch entry with the key of a Virtual_Switch is superseded. With the reserved prefix, such an entry is rejected at upload (design choice 23).
7. The defaults of the two new counts change the exact totals of the existing `network` and `all` bench profiles and of tests that use default counts; design choice 24 sets both counts to 0 there.
8. The Azure reader's `regionWide` copies each field of a network by name, so it would drop `virtualNetworkId` unless it copies that field too.
