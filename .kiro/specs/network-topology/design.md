# Design Document: network-topology

## Overview

The Network_Extension is the first Extension of Rackwalk and the one that the core specs were built to accept. It adds the network of each Data_Hall: the Network_Ports of Hosts and Switches and the Virtual_Interfaces of VMs on the rear of their Equipment, the Switches mounted as Switch_Equipment in Network_Racks, the Network_Cables that run through the Cable_Trays, the Networks to which ports and interfaces belong, and the Connect_Interface and Disconnect_Interface Operations on a VM's Virtual_Interfaces (Requirements 1 to 13).

Like the Generic_Extension, the Network_Extension is an `ExtensionModule`: a data `ExtensionDeclaration` plus the code that the declaration names (the Health_Rule condition functions, the simulation generator, and one Provider_Support per Production_Adapter). It lives in a new workspace package `@rackwalk/extension-network`, laid out as `rackwalk-tech.md` fixes for an Extension package, and depends only on `@rackwalk/contract`. The backend lists the module in `EXTENSION_MODULES`, so the Extension_Registry loads it as it loads the Compute_Extension and the Generic_Extension (hall-model design choice 4). The client part (the appearances and the three.js materials) lives in `@rackwalk/client/src/extensions/network/`, beside the Compute and Generic client parts, because an Extension package may not depend on `@rackwalk/client` (hall-view design choice 9; generic-resources design choice 1).

Almost everything this spec needs already exists as a core extension point, enumerated in the spec's Dependencies (items 1 to 22). The core specs load and validate the declaration, generate the simulated data, place Switch_Equipment, compute health with the declared rules, keep the data current through State_Sync, draw the Hall_Items from the registered appearances, offer and submit the Operations, read Topology_Definitions, and present the kinds in the Fallback_View through generic entries. This design states what the Network_Extension's declaration, code, and appearances provide for those points, and the small set of generic changes to shared code that the network feature is the first to need.

The design rests on these decisions:

1. **One Extension module, built like the Compute_Extension and the Generic_Extension.** `@rackwalk/extension-network` exports `networkExtension: ExtensionModule`, and `backend/src/extensions/modules.ts` lists it after `genericExtension`. The declaration declares the kinds, fields, Health_Signals, default Health_Rules, the Port_Error_Threshold setting, the two Operations, the three Capability_Set features, the Topology_Definition entries, the View_Layer, and the simulation definition. It declares no fallback kind, so it never competes with the Generic_Extension's one fallback kind (hall-model Requirement 9, criterion 30).

2. **The health of every kind is pure condition functions over the item's own and related Health_Signals.** The Health_Aggregator evaluates the default Health_Rules of each kind after the configured rules (hall-model Requirement 4, criteria 12 and 13), in declaration order, and takes the first whose condition holds. Each condition is a pure `HealthCondition` reading the item's `own` Health_Signals, its `settings` (the Port_Error_Threshold), and the `related` Health_Signals that the kind's `healthInputs` name (the cabled ports of a Network_Port, the two ports of a Network_Cable, the ports of a Switch, the members of a Network). The conditions of each kind exclude one another, so the order does not change the result and the totality properties (Requirement 6, criterion 17; Requirement 7, criterion 16) hold by construction.

3. **Reads go through the backend's provider clients; the mapping lives in the extension.** A Provider_Support reader never sees a credential; it receives a pre-built client (`ProviderReadContext.client`) and the `ComputeItems` of the already-read VMs. The AWS and Azure Provider_Supports read the account's network interfaces and networks through new `listNetworkInterfaces()` and `listNetworks()` methods on the backend's `AwsClient` and `AzureClient`, and map the SDK-free records the clients return to Virtual_Interfaces, Networks, and Network_Membership by the table of Requirement 5 (generic-resources design choices 2 and 3). Neither supported provider exposes Hosts or Neighbor_Data, so neither reports Network_Ports, Switches, or Network_Cables (Requirement 5, criterion 15); those are for the Simulated_Adapter and for a later Production_Adapter.

4. **The interface Operations are declared Operations whose Provider_Support changes the provider's traffic rules.** Connect_Interface and Disconnect_Interface are ordinary `OperationDecl`s on the Virtual_Interface Component_Kind, so vm-operations offers, confirms, validates, submits, tracks, and reports them with no change (Dependencies item 9). Their Provider_Support `run` and `checkPermission` carry out the requests of the second table of Requirement 8 (the isolation group on AWS primary interfaces and on Azure, the detach on AWS secondary interfaces), under the requesting User's Cloud_Identity, through methods added to `AwsClient` and `AzureClient`.

5. **The Simulated_Adapter generates a leaf-and-spine network from the declaration.** The simulation definition (counts and faults) is data; the generator is code in the module's `simulation`, drawing every choice from the seeded `RandomSource` it receives, so the same seed reproduces the network (hall-model Requirement 1, criterion 6). The fault pool of hall-model turns the declared faults into Degraded and Critical changes at the Fault_Rate (hall-model design choices 11 and 12). The one shared-code change the simulation needs is a generic "the critical fault of a Component takes the far end of its Link down too", for the port-down fault that fails both ports of a cable (Requirement 11, criterion 16).

6. **Cues without colour, drawn by generic client additions.** The network-port link light, the virtual-interface connection cue, and the dashed-when-down Network_Cable are drawn by small generic additions to the client appearance model: a state cue on a Component appearance and a down-dash on a Link appearance, so the Hall_Renderer shows Link_State, Connection_State, and a down cable without colour perception (Requirement 10, criteria 4, 5, and 7).

### Scope and non-goals

In scope now: the whole Extension_Declaration (Requirements 1 to 4, 6 to 11); the default Health_Rules and their condition functions (Requirements 6 and 7); the simulation definition and generator, and the interface-operation simulation changes (Requirement 11); the AWS and Azure Provider_Supports, their network reads, and the interface Operations at the provider (Requirements 5 and 8), since vm-operations and administration are built; the client appearances of Requirement 10; the Topology_Definition entries (Requirement 9); the network scale budget measured with the bench harness (Requirement 12); and the pluggability checks (Requirement 13). The property, invariant, and model-based criteria of Requirements 6, 7, 9, 11, and 13 become fast-check correctness properties.

Deferred to the fallback-view build (as generic-resources deferred its 2D part): the Fallback_View entries for Switch_Equipment, Network_Ports, Virtual_Interfaces, Network_Cables, and Networks come from fallback-view's generic Extension entries (Dependencies item 8; fallback-view Requirement 3, criteria 14 to 20), so this design states only what the declaration provides for those entries (fields marked for display, search fields, the View_Layer, and the Network_Membership Association_Kind) and does not design the Fallback_View. Requirement 12, criterion 4 (the Fallback_View times at the network scale) is measured once fallback-view is built.

Out of scope by the spec and the product context: creating, deleting, or configuring Networks; any network configuration other than the isolation group that Disconnect_Interface applies and Connect_Interface removes; remote console; bulk operations.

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

### Health computation

The Health_Aggregator is pure and provider-independent (hall-model design "Health_Aggregator"). For each Network_Port, Virtual_Interface, Network_Cable, Switch, and Network it evaluates the configured Health_Rules of the item's kind, then the Network_Extension's default rules in declaration order, and assigns the first match, recording the reason for a Degraded, Critical, or Unknown state (hall-model Requirement 4, criteria 10 to 13). The related Health_Signals that a condition reads are the own Health_Signals of the Hall_Items that the kind's `healthInputs` name, never their states, so no state depends on itself (hall-model Requirement 4, criteria 17 to 20). The Equipment of a Host, a Switch, or a VM takes the worst of its entity's state and its counted Components' states (Network_Ports and Virtual_Interfaces count; the Network_Port opt-out keeps a no-signal port from forcing Unknown; Network_Cables count toward nothing).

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

## Components and Interfaces

### The Extension_Declaration (`@rackwalk/extension-network/src/declaration.ts`)

The declaration is data with no functions, so the registry validates it and tests generate variations. It exports `NETWORK_EXTENSION_NAME = "Network"`, `NETWORK_FEATURES = { interfaces: "network-interfaces", cabling: "network-cabling", operations: "interface-operations" }`, `NETWORK_KINDS` (Switch, Switch_Equipment, Network_Rack, Network, Network_Port, Virtual_Interface, Network_Cable, Network_Membership), `NETWORK_OPERATIONS = { connect: "Connect_Interface", disconnect: "Disconnect_Interface" }`, `NETWORK_FIELDS`, `NETWORK_SETTINGS = { portErrorThreshold: "portErrorThreshold" }`, `NETWORK_SIGNALS`, and `NETWORK_COUNTS`. It states, in the shapes of `@rackwalk/contract`:

- `name: "Network"`, `enabledByDefault: true`, `viewLayer: "Network"`, no `fallbackKind` (Requirement 1, criteria 1, 2, and 7; design choice 6).
- `entityKinds`:
  - **Switch**: fields `model`, `managementAddress` (the latter `searchField`); Health_Signal `faultStatus` (string); `healthInputs: { componentKinds: [Network_Port], linkKinds: [Network_Cable] }` so the rules read the Switch's ports and their cabled ports (Requirement 7, criterion 1).
  - **Network**: fields `networkKind`, `vlanId` (the latter `searchField`); Health_Signal `faultStatus` (string); `healthInputs: { members: true }` (Requirement 7, criterion 8). No Equipment_Kind represents it, so it is a Group_Entity with no place in the Layout (Requirement 2, criterion 2).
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

The generator (`SimulationGenerator.generate`) receives `{ compute, counts, random }` and returns `{ entities, components, links }`: the Switches (`entities`), the Networks (`entities`), the Network_Ports and Virtual_Interfaces (`components`, each with `groupEntities` for its Network membership), and the Network_Cables (`links`). It draws every identifier, address, and placement from `random` so the same seed reproduces them. `operationChanges` holds Connect_Interface and Disconnect_Interface: each sets the target Virtual_Interface's `connectionState` to Connected or Disconnected and changes nothing else (Requirement 11, criteria 19 and 20). The generator builds (design choice 13):
- Per Region, per Availability_Zone: `leafSwitchesPerZone` leaf Switches (reported with the zone) and `networksPerZone` Networks (`networkKind` VLAN, distinct `vlanId` 1 to 4,094). Per Data_Hall: `spineSwitchesPerDataHall` spine Switches (reported with no single zone). All with `faultStatus` `no-fault` on Switches and no `faultStatus` on Networks.
- Per Host: `networkPortsPerHost` Network_Ports on distinct leaf Switches of the Host's zone (while there are enough), each cabled to one leaf-switch port; per leaf Switch: one cable to each spine Switch; each Switch gets exactly the ports its cables need. Every port reports `linkState` Up, `administrativeState` Up, `errorRate` 0, and `speed` equal to its cable's `speedMbps`.
- Per VM: `virtualInterfacesPerVm` Virtual_Interfaces with `connectionState` Connected, the VM's own IP addresses spread one address per interface, a unique `mac`, and a `disconnectMethod` drawn by the `percentBlock` and `percentDetach` shares, the rest `disconnect`.
- Memberships: each Virtual_Interface and each Host Network_Port a member of one zone Network so the per-Network counts differ by at most one; each leaf-switch port cabled to a Host a member of that Host's port's Network; every other switch port a member of none. A Network with no member is left out (decisions item 31). With hide-Hosts, only Virtual_Interfaces, Networks, and their memberships are generated.

The Simulated_Adapter needs no Provider_Support; it uses this generator and the fault pool (hall-model design "Simulated_Adapter").

### The Provider_Supports (`src/provider/aws.ts`, `src/provider/azure.ts`)

Each holds one reader of kinds `[Virtual_Interface, Network, Network_Membership]` and the two interface-operation entries. The reader calls `client.listNetworkInterfaces()` and `client.listNetworks()` and maps by the table of Requirement 5:

- Each attached network interface, and each detached interface that carries the Rackwalk record (AWS, Requirement 8, criterion 17), becomes one `RawComponent` Virtual_Interface with `entityProviderId` the VM's provider identifier, `fields` `{ mac, ipAddresses, connectionState, disconnectMethod }`, `healthSignals` `[{ connectionState }]` and no `faultStatus` (neither provider reports one, Requirement 5, criterion 19; decisions item 43), and `groupEntities` the identifiers of its subnet Network and its VPC/virtual-network Network.
- `connectionState` is Disconnected where the interface is in the isolation state of the second table (only the isolation group on the interface, or detached and carrying the record), Connected otherwise (Requirement 8, criterion 13).
- `disconnectMethod` is `block` for an Azure interface and an AWS primary interface, `detach` for an AWS secondary interface (Requirement 5, criterion 18; second table).
- Each subnet is a Network of `networkKind` `subnet`, and each VPC or virtual network a Network of `networkKind` `virtual network`; a network interface is a member of both, so selecting either shows the VMs that share it (Requirement 5, criteria 6 and 7; decisions item 43). `vlanId` is set only where the provider reports a VLAN number (neither AWS nor Azure does for these).

The interface-operation entries (`ProviderOperationSupport`) carry out Disconnect_Interface and Connect_Interface through the client methods of design choices 10 and 11, under the operation client the Production_Adapter builds from the User's Cloud_Identity (`ProviderOperationContext.client`; vm-operations `operationClientFor`). `run` records the prior rules before it changes the interface (Requirement 8, criterion 14), creates the isolation group where none exists (criterion 16), and for the detach method keeps reporting a detached interface from the record and fails Connect where the provider refuses the attach (criteria 17 and 18). `checkPermission` returns Permitted only where every request of the Operation is permitted (criterion 11; decisions item 44), through the dry-run (AWS) or the permitted-actions list (Azure). A Connect of a block-method interface with no record returns an error and changes nothing (criterion 15).

### The backend provider clients

`AwsClient` and `AzureClient` (built in administration) gain the network read and interface-operation methods of design choices 10 and 11, keyed off the SDK clients they already hold, with the same error classification: a refused read for lack of permission is recorded and does not fail the retrieval (administration Requirement 2, criterion 25), an authentication error, rate-limit response, or other provider error fails it. No provider message that could carry a credential reaches a record.

### The ProductionAdapter and Simulated_Adapter changes

- `ProductionAdapter` is unchanged in shape: the network reader runs in the second stage with the VMs' `ComputeItems` (administration design "ProductionAdapter"), and the interface Operations join `operations` through the Provider_Support's `operations` entries by name (vm-operations design "adapters/production-adapter.ts"). `operationClientFor` already builds the User's Cloud_Identity client.
- The Simulated_Adapter's fault pool (`adapters/simulated/schedule.ts`) applies and recovers `criticalSpreadsAlong` (design choice 8): when it applies a Component's critical values, it finds the Components that a Link of the named Link_Kinds connects to the faulted Component and applies the same values to them, recording the prior signals of every touched Component for recovery.

### The client appearances (`@rackwalk/client/src/extensions/network/`)

`appearances.ts` exports `NETWORK_CLIENT_PART`, a `ClientExtensionPart` for the Extension `"Network"`, with:
- `network-switch` (`EquipmentAppearance`): a Switch_Equipment face style with a shape, pattern, or text cue on front and rear that differs from Host_Servers and VM_Servers without colour (Requirement 10, criterion 2).
- `network-port` (`ComponentAppearance`): a marker style and a `stateCue` over `linkState` with distinct Up, Down, and Unknown symbols, the Unknown symbol where no `linkState` is reported, each differing from the Health_State icon shapes (Requirement 10, criterion 4; design choice 12).
- `virtual-interface` (`ComponentAppearance`): a marker style and a `stateCue` over `connectionState` with distinct Connected, Disconnected, Pending, and Unknown symbols (Requirement 10, criterion 5).
- `network-cable` (`LinkAppearance`): a line style, the per-Health_State dash pattern of `LINK_HEALTH_PATTERNS`, and `downField: { field: "linkState", value: "Down" }` so a down cable is dashed (Requirement 10, criteria 6 and 7).
- `network-rack` (`OverviewAppearance`): an outline and pattern that no other Rack_Kind takes, which the registry's `same-overview-look` check enforces (Requirement 10, criterion 3). Host_Rack is `solid`/`none`, VM_Rack `double`/`none`, Generic_Rack `dashed`/`dots`, the plain cell `dotted`/`none`, so `network-rack` takes a free pair such as `thick`/`cross-hatch`.

`three-appearances.ts` exports `NETWORK_THREE_PART` with the `network-switch` face material, the network-port and virtual-interface marker materials and their cue glyphs, and the network-cable line material. `bootstrap.ts` registers `NETWORK_CLIENT_PART` in `buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART, NETWORK_CLIENT_PART])`, and `bootstrap-three.ts` lists `NETWORK_THREE_PART` after the others. The state-cue resolution lives in `render-model/component-instances.ts` and the down-dash in `render-model/link-instances.ts`, both generic (design choice 12).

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

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The Network_Extension's own code is pure: the Health_Rule conditions, the simulation generator, the operation changes, and the provider mapping. These properties test that code and the core behaviour it drives where the behaviour varies with input. Declaration contents, the Capability_Set wiring, the appearances, the address forms, the interface-operation requests at the provider, and the timing budgets are covered by the example, integration, and benchmark tests of the Testing Strategy. Determinism of the simulated data (hall-model Requirement 1, criterion 6) is hall-model's Property 1; the generator draws only from the seeded `RandomSource` it receives, so Property 7 below asserts the generated shape and determinism holds by construction.

### Property 1: Network_Port, Virtual_Interface, and Network_Cable health is total and single-ruled

*For all* Network_Ports, Virtual_Interfaces, and Network_Cables, and all values of their input Health_Signals in which each Network_Port reports both `linkState` and `administrativeState` or no Health_Signal and each Virtual_Interface reports a `connectionState` or no Health_Signal, with no configured Health_Rule for the Network_Extension's kinds, the Health_Aggregator assigns the Health_State of exactly one of the Network_Extension's default rules for the item's kind — or Unknown where no input Health_Signal arrived — and records no input Health_Signal value as unmatched.

**Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.9, 6.10, 6.11, 6.13, 6.14, 6.15, 6.16, 6.17**

### Property 2: Switch and Network health is total and single-ruled

*For all* Switches and Networks, and all values of their input Health_Signals in which each Network_Port reports both `linkState` and `administrativeState` or no Health_Signal and each Virtual_Interface reports a `connectionState` or no Health_Signal, with no configured Health_Rule for the Network_Extension's kinds, the Health_Aggregator assigns the Health_State of exactly one of the Network_Extension's default rules for the item's kind — or Unknown where no input Health_Signal arrived — and records no input Health_Signal value as unmatched.

**Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.10, 7.11, 7.12, 7.13, 7.14, 7.15, 7.16**

### Property 3: The Port_Error_Threshold decides the Degraded boundary

*For all* Network_Ports that report `linkState` Up, `administrativeState` Up, and an `errorRate`, and all Port_Error_Threshold values in range, the Network_Port is Degraded exactly when the `errorRate` is strictly above the threshold in effect and Healthy otherwise.

**Validates: Requirements 6.5, 6.6, 6.8**

### Property 4: The provider mapping follows the Requirement 5 table

*For all* `ProviderNetworkInterface` and `ProviderNetwork` records, the AWS reader and the Azure reader each map every network interface to a Virtual_Interface Component of the interface's VM whose `mac`, `ipAddresses`, `connectionState`, and `disconnectMethod` are the record's, with no `faultStatus`, and whose group memberships are the interface's subnet Network and that subnet's VPC/virtual-network Network; map every subnet to a Network of kind `subnet` and every VPC or virtual network to a Network of kind `virtual network`; and report `connectionState` Disconnected exactly for an interface in the isolation state the second table of Requirement 8 names.

**Validates: Requirements 5.2, 5.6, 5.7, 5.18, 5.19, 8.13**

### Property 5: The simulation generates the configured leaf-and-spine network

*For all* simulation counts within their ranges and all `compute` inputs of Regions, Availability_Zones, Hosts, and VMs, the generator produces, in each Data_Hall, exactly `leafSwitchesPerZone` leaf Switches per Availability_Zone, `spineSwitchesPerDataHall` spine Switches, `networkPortsPerHost` Network_Ports per Host, `virtualInterfacesPerVm` Virtual_Interfaces per VM, and the non-empty zone Networks up to `networksPerZone`; cables each Host port to a leaf-switch port and each leaf Switch to each spine Switch, generating each Switch exactly the ports its cables need; reports every generated Network_Port with `linkState` Up, `administrativeState` Up, `errorRate` 0, and `speed` equal to its cable's, and every generated Virtual_Interface with `connectionState` Connected; makes each Virtual_Interface and each Host Network_Port a member of exactly one zone Network with the per-Network counts differing by at most one; and gives the Virtual_Interfaces the disconnect methods block and detach in the configured percentages and the rest `disconnect`.

**Validates: Requirements 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.11, 11.12, 11.13, 11.14, 11.24**

### Property 6: A simulated Connect or Disconnect changes only the Connection_State

*For all* generated Virtual_Interfaces, applying the Connect_Interface operation change sets the target's `connectionState` to Connected and applying the Disconnect_Interface operation change sets it to Disconnected, and neither changes any other field or Health_Signal of the target or of any other generated item.

**Validates: Requirements 11.19, 11.20**

### Property 7: Hidden Hosts leave only interfaces and networks

*For all* simulation counts within their ranges with the hide-Hosts setting enabled, the generated data holds, of the Network_Extension's kinds, only Virtual_Interfaces, Networks, and the memberships of Virtual_Interfaces in Networks, and no Switch, Network_Port, or Network_Cable.

**Validates: Requirements 11.15**

### Property 8: The Inventory_Service skips no generated network item

*For all* simulation counts within their ranges and all random seeds, the Inventory_Service skips none of the Network_Ports, Virtual_Interfaces, and Network_Cables that the Simulated_Adapter generates.

**Validates: Requirements 11.22**

### Property 9: A faultless simulated network is Healthy

*For all* simulation counts within their ranges with a Fault_Rate, Read_Failure_Percentage, and Rate_Limit_Rate of 0 and no Authentication_Failure_Period, all random seeds, and all sequences of simulated Connect_Interface and Disconnect_Interface Operations, with no configured Health_Rule for the Network_Extension's kinds, the Health_Aggregator assigns Healthy to every generated Switch, Network_Port, Virtual_Interface, and Network_Cable and to every generated Network that has at least one member.

**Validates: Requirements 11.23**

### Property 10: Topology_Definitions change no Host, VM, Virtual_Interface, or Network

*For all* reported Inventories and Topology_Definitions in effect, with the Network_Extension the only enabled Extension, the Inventory of each Data_Hall holds the same Hosts, VMs, Virtual_Interfaces, and Networks as with no Topology_Definition in effect.

**Validates: Requirements 9.7**

### Property 11: Disabling the Network_Extension equals a core-only Rackwalk

*For all* data that Cloud_Adapters report, Topology_Definitions in effect, Layout_Definitions, Previous_Layouts, and sequences of VM and Host Operation requests, with the Network_Extension disabled and the Compute_Extension the only enabled Extension, the Layout, the Health_States, the hall data, and the acceptance decisions and Operation_Statuses of those requests equal those of a Rackwalk built from the core specs alone with the same inputs.

**Validates: Requirements 13.1, 13.2**

## Error Handling

The Network_Extension adds no error category. It uses the paths that hall-model, administration, and vm-operations built.

- **A refused network read.** Where AWS or Azure refuses `listNetworkInterfaces()` or `listNetworks()` for lack of permission, the client classifies it as a refused read; the Production_Adapter leaves out the network items, completes the retrieval with the VMs, and records one `IncompleteRead` for the refused kind (hall-model design choice 17; administration Requirement 2, criterion 25). An authentication error, rate-limit response, or other provider error fails the retrieval as any other read does. No provider message reaches a record; problem texts name the service and the error code only.
- **A structurally invalid network item.** A reported or Topology-added Network_Port, Virtual_Interface, or Network_Cable that breaks the structure rules — a Component on an entity whose Equipment holds no such Component_Kind, a Network_Cable not between two Network_Ports of one Data_Hall, a Network_Port of a VM, a Network_Cable naming a Virtual_Interface, or a membership naming a non-member kind — is skipped and recorded for Administrators (hall-model Requirement 9, criteria 15, 16, and 24). The Network_Extension declares the member kinds, so a membership of any other kind is skipped (Requirement 4, criterion 10).
- **An interface Operation that cannot be carried out.** A Connect_Interface of a block-method interface whose network interface carries no record returns an error and changes nothing (Requirement 8, criterion 15); a Connect_Interface of a detach-method interface that the provider refuses to attach keeps the record and returns the provider's error (criterion 18); a permission check the provider cannot answer gives Unknown, and the Operation is offered but may fail (Requirement 8, criterion 11; vm-operations error handling). A detached interface of a deleted VM is a Component without an entity, which the Inventory_Service skips and records (decisions item 42).
- **A Network_Port, Virtual_Interface, or Network_Cable with no input Health_Signal.** It is Unknown by the no-data path (hall-model Requirement 4, criterion 9). A Network_Port Unknown only for want of signals does not force its Equipment Unknown (the opt-out, Requirement 4, criterion 11); a Switch or Network takes Unknown through its own no-fault-status rules where its ports or members give no signal (Requirement 7, criteria 7 and 14).
- **A simulation count out of range.** The registry aborts startup and names the Extension, the count, and the range (hall-model Requirement 1, criterion 28).
- **A disabled Network_Extension.** The registry holds only enabled declarations, so no network kind, feature, Provider_Support, appearance, or simulation data takes effect; the Inventory, Layout, and Health_States hold none of the Network_Extension's kinds, and a provider's virtual network interfaces and networks fall to the Generic_Extension's fallback kind where it is enabled (Requirement 13; decisions item 2).

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run`, never in watch mode. `@rackwalk/extension-network` may not depend on `@rackwalk/backend`, so the extension package holds only tests that need no backend, and every test that needs the Health_Aggregator, the Layout_Mapper, the registry, normalization, a client, or the State_Sync lives in `@rackwalk/backend` or `@rackwalk/client`. Build before typecheck and test, since both use the built output of `@rackwalk/contract` and `@rackwalk/extension-network`.

### Property-based tests

Each correctness property is one property-based test, at least 100 iterations, tagged `Feature: network-topology, Property {number}: {property text}`.

| Property | Package and file | What it runs |
|---|---|---|
| 1 | backend, `test/network-extension.health.property.test.ts` | The Health_Aggregator with the Compute and Network modules, over generated Network_Ports, Virtual_Interfaces, and Network_Cables with any signal combination, and their cabled ports |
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

The extension package's helpers (the stub random source and the `ProviderNetworkInterface`/`ProviderNetwork` arbitraries) sit in `packages/extension-network/test/support/`.

### Unit and example tests

In `@rackwalk/extension-network`:
- the declaration: the name, `enabledByDefault`, the View_Layer, no fallback kind (Requirement 1); the three features and their kind and Operation assignments (Requirement 1, criteria 3 to 6); the Switch and Network entity kinds, Switch_Equipment, Network_Rack with slot count 40 and position `last`, and the fields and Health_Signal value sets (Requirement 2); the Component_Kinds with Panel_Face, `countsTowardEquipment`, the Network_Port opt-out, the Link_Kind route, the Network_Membership member kinds, and the disconnect-method values (Requirement 4); the Port_Error_Threshold setting range and default (Requirement 6, criterion 8); the two Operations' validity tables, disruptive flags, conflicts, and impact templates (Requirement 8, criteria 1 to 8); the topology entries and the cloud-adapter-only marks (Requirement 9); the appearance identifiers and the display and search field marks (Requirement 10, criteria 1, 8 to 10); the simulation counts (Requirement 11, criterion 1);
- the health conditions on representative signal combinations, including an admin-down port, a down-while-admin-up port, a derived switch port, a cable with one down port, a switch and a network with and without a fault status;
- the generator example of Requirement 11, criterion 21 (416 Switches, 44,800 Network_Ports, 80,000 Virtual_Interfaces, 22,400 Network_Cables, 4,000 Networks in one Data_Hall);
- the address-form helper on valid and malformed MAC and IP strings (Requirement 10, criterion 11);
- a structural check that the package imports only `@rackwalk/contract` at run time (Requirement 13, criterion 2).

In `@rackwalk/backend`:
- the registry with the default modules: the Network_Extension enabled without a setting and disabled by `enabled: false` (Requirement 1, criterion 2); the AWS and Azure Capability_Sets include `network-interfaces` and `interface-operations` and not `network-cabling` (Requirement 5, criteria 1, 8, 15, 16);
- `AwsClient`/`AzureClient` network reads with the mock SDKs: interfaces attached and detached, subnets and VPCs/virtual networks, the isolation-state Connection_State, and a refused read recorded as `incomplete-data`;
- the interface-operation entries with mock SDKs: Disconnect records then replaces the security groups (AWS primary) or network security group (Azure) or detaches (AWS secondary); Connect restores; the isolation group is created on first use; a block-method Connect with no record errors; a detach-method Connect that the provider refuses keeps the record; the permission check is Permitted only when every request is permitted;
- the fault pool: a port-down critical fault sets both the port and its cabled ports Down and recovery restores them, and the cable-speed degraded fault lowers one port's speed only (design choice 8);
- an end-to-end simulated hall: Switch_Equipment in Network_Racks last in their Row, spine Switches in a Row with no Availability_Zone, a search for a MAC or IP finds the port or interface, and turning the Network View_Layer off hides the Components and Links (Requirement 3; Requirement 10).

In `@rackwalk/client`:
- `NETWORK_CLIENT_PART` with the Compute and Generic parts: no appearance-identifier conflict, the `network-rack` Overview_Map look differs from Host_Rack, VM_Rack, Generic_Rack, and the plain cell, and the network-port and virtual-interface state cues and the network-cable down-dash resolve from a Component's or Link's fields (Requirement 10, criteria 1 to 7);
- `component-instances.ts` with a `stateCue`: the cue symbol for each value and the Unknown symbol where the field is absent;
- `link-instances.ts` with a `downField`: a Link dashed when a connected Component reports the value and solid otherwise, combined with the Health_State pattern.

### Integration tests (few, representative, in `@rackwalk/backend/test/`)

- **AWS and Azure network reads:** a Production_Adapter read through the registrations with the mock SDKs whose lists hold interfaces on reported VMs in subnets and VPCs/virtual networks; the interfaces become Virtual_Interfaces with the mapped fields and the two memberships, the subnets and VPCs become Networks, and a refused network read records an `incomplete-data` problem (Requirement 5).
- **Simulated faults:** the Simulated_Adapter with the Network_Extension and a Fault_Rate: a port-down fault turns both ports, their Network_Cable, and their Equipment Critical and a member Network Degraded or Critical; a cable fault turns only the Network_Cable Degraded; an interface fault turns the Virtual_Interface and its VM_Server Critical; each recovers to the prior state (Requirement 11, criteria 16 to 18).
- **Interface Operations on the Simulated_Adapter:** a Disconnect then a Connect through the Operation_Service move the Virtual_Interface's Connection_State to Disconnected and back and change nothing else, under the requesting User's Cloud_Identity (Requirement 8; Requirement 11, criteria 19 and 20).

### Performance tests (benchmark, not PBT)

The bench harness runs with `RACKWALK_BENCH_PROFILE=network` (design choice 14): one Data_Hall at the network scale of Requirement 11, criterion 21, with the Compute_Extension and the Network_Extension as the only enabled Extensions. `bench/hall-data.perf.ts` checks the counts and measures the Layout-and-state response against the 8 seconds of hall-model Requirement 7, criterion 1, a 1,000-change State_Sync update to 50 clients against the 20 seconds of hall-model Requirement 7, criterion 2, and the first full refresh against the 30 seconds of hall-model Requirement 7, criterion 3 (Requirement 12, criteria 1 and 2; decisions item 47). `bench/client/benchmark-walk.walk.ts` with the same profile and the real network appearances measures, on Reference_Hardware with the Network_Layer on, at least 30 frames per second over the Benchmark_Walk, a navigable Hall_View within 15 seconds, and a 1,000-change update shown within 1 second (Requirement 12, criterion 3; hall-view Requirement 8, criteria 1 to 3). As `rendering-spike.md` records, the spike measured a network-scale fabric (416 Switches, 124,800 Components, 22,400 Links) and met the frame-rate bound, but not with the generic scale added and not on the Reference_Hardware; these runs produce the owed measurements. The Fallback_View budget (Requirement 12, criterion 4) is deferred with the fallback-view work.

### Why not property-based everywhere

Declaration contents, the Capability_Set wiring, and the appearance registration are fixed data checked once, so example tests catch a mistake and 100 iterations add nothing. The client appearances and the interface-operation requests test visuals and provider wiring through example and mock-SDK tests. The timing budgets do not vary with generated input and are measured. The determinism of the generated data is hall-model's property and is not duplicated; Property 5 asserts the configured output, which holds because the generator draws only from the seeded source.
