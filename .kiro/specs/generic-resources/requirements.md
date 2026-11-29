# Requirements Document

## Introduction

This spec covers the Generic_Extension, the second Extension of Rackwalk. The Generic_Extension shows every resource of a cloud account that nothing else in Rackwalk shows. Each such resource, for example a disk, a database, or a load balancer, becomes a Generic_Resource and appears as Generic_Equipment in a Generic_Rack, so that nothing that the provider reports is missing from the Data_Hall, apart from the types of resources that an Administrator lists to be left out. It covers:

- enabling the Generic_Extension and the Capability_Set feature through which Cloud_Adapters report Generic_Resources;
- the entity kind Generic_Resource as the fallback kind, the Equipment_Kind Generic_Equipment, the Rack_Kind Generic_Rack, and the placement of Generic_Equipment;
- the fields and the Health_Signal of a Generic_Resource and the default Health_Rules;
- the Generic_Resources that the Production_Adapters report for AWS and Azure;
- the appearances, the field marked for display, and the search fields;
- the simulation definition, from which the Simulated_Adapter generates Generic_Resources;
- the generic scale at which the core performance criteria apply;
- the check that Rackwalk with the Generic_Extension disabled holds no Generic_Resource.

This spec builds on hall-model (#[[file:.kiro/specs/hall-model/requirements.md]]), hall-view (#[[file:.kiro/specs/hall-view/requirements.md]]), and administration (#[[file:.kiro/specs/administration/requirements.md]]). The 2D presentation of Generic_Equipment comes from the generic entries of fallback-view (#[[file:.kiro/specs/fallback-view/requirements.md]]). The product overview, the spec map, the Extension model, the assumptions, and the shared glossary are in #[[file:.kiro/steering/rackwalk-product.md]].

This spec states the contents of the Generic_Extension's Extension_Declaration and the behavior that only the Generic_Extension has. In a criterion in which the Generic_Extension declares a part, that part is a content of the Generic_Extension's Extension_Declaration. The core specs apply their criteria to every kind that an Extension_Declaration declares, so this spec refers to those criteria and does not restate them:

- **hall-model** checks the Extension_Declaration, includes the Generic_Resources in the Inventory, places Generic_Equipment, computes the Health_State of every Generic_Resource, keeps the data current through the State_Sync, and sends it to Rackwalk_Clients and the Search_Service.
- **hall-view** draws the Generic_Racks and the Generic_Equipment in the appearances that this spec declares, shows the Front_Panel and the details of each Generic_Equipment item, and finds Generic_Resources through search.
- **administration** adds the Production_Adapters, which read the Generic_Resources as the Provider_Support of this spec states, and places Generic_Equipment through Layout_Definitions.
- **fallback-view** presents every Generic_Equipment item through its generic entries.

A Generic_Resource is shown and not operated. The Generic_Extension declares no Operation, so vm-operations offers none on Generic_Equipment, and the Front_Panel of a Generic_Equipment item shows the details only.

A resource is a Generic_Resource only while nothing else shows it. The VMs of a provider are VMs. A resource that another enabled Extension reports as one of its own kinds, such as a virtual network interface that the Network_Extension reports as a Virtual_Interface, is no Generic_Resource. While that Extension is disabled, the same resource is a Generic_Resource (hall-model Requirement 9, criterion 29).

Parts of this spec take effect in the build order of the spec map. The kinds, the placement, the default Health_Rules, the visuals, and the search fields take effect with hall-model and hall-view, on the Simulated_Adapter through the simulation definition of Requirement 6. Requirement 4 takes effect once administration adds the Production_Adapters.

### Dependencies

This spec relies on the following criteria of the core specs. Together the items list every core extension point that this spec uses (Requirement 8).

1. **Loading and checking the Extension_Declaration** (covered). hall-model Requirement 9, criteria 1 to 8 load the Extension_Declaration of the enabled Generic_Extension, read the Generic_Slots_Per_Rack from the Backend_Configuration, and stop startup on a declaration that breaks the rules for kinds. hall-model Requirement 9, criterion 30 stops startup where more than one fallback kind is declared.
2. **The fallback kind** (covered). hall-model Requirement 9, criterion 29 has each Cloud_Adapter whose Capability_Set includes the generic resources feature report as a Generic_Resource each resource that the Cloud_Adapter reads for that kind and reports as nothing else. hall-model Requirement 9, criterion 31 leaves out the types of resources that a Cloud_Connection lists to be left out, which administration Requirement 1, criterion 19 lets an Administrator enter. hall-model Requirement 9, criteria 9 to 12 report, include, and identify the Generic_Resources. hall-model Requirement 2, criterion 10 and administration Requirement 2, criterion 24 give every Region that holds a Generic_Resource a Data_Hall, also in an account without VMs.
3. **Placement** (covered). hall-model Requirement 3, criteria 3, 10, 24 to 26, 28 to 31, and 33 place each Generic_Equipment item in one Rack_Slot of a Generic_Rack, in a Row of the Generic_Resource's Availability_Zone or in a Row that holds no Availability_Zone, after the Racks that stand first or in the middle of the Row, and keep every existing Rack in place. hall-model Requirement 9, criterion 19 removes only the Generic_Racks, and the Rows that held only Generic_Racks, when the Generic_Extension is disabled.
4. **Health** (covered). hall-model Requirement 4, criteria 2, 9, 12 to 14, and 22 apply the default Health_Rules of this spec, assign Unknown to a Generic_Resource without a status, and keep a Generic_Equipment item without a status out of the Health_State of its Rack.
5. **Provider_Support** (covered). hall-model Requirement 9, criterion 28 lets a Production_Adapter include the generic resources feature only where the Provider_Support of this spec covers it, and administration Requirement 2, criteria 7 and 13 have the Production_Adapter read the Generic_Resources as that Provider_Support states, with the Cloud_Connection's credentials.
6. **Hall data, display, and search** (covered). hall-model Requirement 5 and Requirement 8, criteria 5, 8, 13 to 15, 22, and 23 refresh and send the Generic_Resources and their Health_States. hall-view Requirement 1, criteria 10 and 11, Requirement 2, criterion 6, Requirement 3, and Requirement 4 draw, find, and show them, and fallback-view Requirement 3 presents them in the Fallback_View. hall-view Requirement 10, criterion 12 lists no View_Layer for an Extension that declares none.
7. **Simulation definition** (covered). hall-model Requirement 1, criteria 6, 8, 9, 12, 26, and 28 generate the Generic_Resources as Requirement 6 states, apply the random seed, the Fault_Rate, and the Fault_Duration to them, include the generic resources feature in the Capability_Set of the Simulated_Adapter, and stop startup on a count outside its declared range. administration Requirement 1, criteria 2 and 12 let Administrators enter and check the counts of saved Cloud_Connections.
8. **Layout_Definitions** (covered). administration Requirement 3 reads, exports, and applies Layout_Definitions that place the Equipment of every Equipment_Kind and set the number of Rack_Slots of every Rack_Kind, which includes Generic_Equipment and the Generic_Slots_Per_Rack.

### Additions to Confirm

The Additions to Confirm of this spec, items 1 to 18, are in `.kiro/specs/generic-resources/decisions.md`, under the item numbers that this spec and the other specs cite. Each item records behavior that was added or chosen while these requirements were written, names the criteria that state it, and gives the reason. The items titled "(user decision)" record decisions of the user. The user marked items 1 to 15 as reviewed on 2026-11-25. Item 16 was added on 2026-11-27, and items 17 and 18 on 2026-11-28. Each item can still be revised. The criteria below are complete without the items.

## Glossary

Shared terms are defined in #[[file:.kiro/steering/rackwalk-product.md]]. The terms below are new in this spec and also appear in the shared glossary.

- **Generic_Equipment**: The Equipment_Kind of Generic_Resources.
- **Generic_Extension**: The Extension defined in the generic-resources spec. It shows every resource of a cloud account that no other enabled Extension shows.
- **Generic_Rack**: The Rack_Kind that holds Generic_Equipment.
- **Generic_Resource**: A resource that a Cloud_Adapter reports and that is no entity, Component, or Link of a kind of another enabled Extension, such as a disk, a database, or a load balancer. Generic_Resource is the fallback kind of the Generic_Extension. A Generic_Resource is shown as Generic_Equipment in a Generic_Rack and has no Operations.
- **Generic_Slots_Per_Rack**: The number of Rack_Slots in each Generic_Rack. Configurable from 1 to 48. Default 40.

## Requirements

### Requirement 1: Generic Extension Declaration

**User Story:** As an Operator, I want every resource of my cloud account in the hall, also the resources that Rackwalk has no special presentation for, so that the hall shows the whole account and I never wonder what is missing.

#### Acceptance Criteria

1. THE Generic_Extension SHALL declare the Extension name Generic in the Generic_Extension's Extension_Declaration.
2. WHERE the Backend_Configuration sets no value for whether the Generic_Extension is enabled, THE Rackwalk_Backend SHALL enable the Generic_Extension.
3. THE Generic_Extension SHALL declare the Capability_Set feature generic resources and assign the entity kind Generic_Resource to that feature (hall-model Requirement 9, criteria 9 and 10).
4. THE Generic_Extension SHALL declare the entity kind Generic_Resource as the fallback kind (hall-model Requirement 9, criterion 29).
5. THE Generic_Extension SHALL declare no Component_Kind, no Link_Kind, no Association_Kind, no View_Layer, no Operation, no setting, and no Topology_Definition entry.

### Requirement 2: Generic Resources, Equipment, and Racks

**User Story:** As an Operator, I want each of these resources as a unit in a rack of its zone, labeled with what it is, so that I can walk to it and read it like any other equipment.

#### Acceptance Criteria

1. THE Generic_Extension SHALL declare the entity kind Generic_Resource, represented by the Equipment_Kind Generic_Equipment.
2. THE Generic_Extension SHALL declare the Equipment_Kind Generic_Equipment with a height of 1 Rack_Slot and with the Generic_Rack as the only Rack_Kind that holds Generic_Equipment (hall-model Requirement 3, criteria 3 and 24).
3. THE Generic_Extension SHALL declare the Rack_Kind Generic_Rack, which holds Generic_Equipment only, with 40 as the declared number of Rack_Slots, so that the Generic_Slots_Per_Rack is 40 where neither the Layout_Definition nor the Backend_Configuration sets the Generic_Slots_Per_Rack (hall-model Requirement 3, criteria 22 and 29).
4. THE Generic_Extension SHALL declare that the Racks of the Generic_Rack Rack_Kind stand last in a Row (hall-model Requirement 3, criterion 33).
5. THE Generic_Extension SHALL declare no Rows for the Generic_Equipment of a Generic_Resource that belongs to no single Availability_Zone, so that the Layout_Mapper places that Generic_Equipment in a Generic_Rack within a Row that holds no Availability_Zone (hall-model Requirement 3, criterion 28).
6. THE Generic_Extension SHALL declare for the Generic_Resource entity kind the fields provider type, which holds the name that the provider gives the type of the resource, and tags, which holds the names and values of the tags that the provider reports for the resource.

### Requirement 3: Health of Generic Resources

**User Story:** As an Operator, I want a generic resource to show a health state only where the provider reports one, so that the lights never claim more than Rackwalk knows.

A Generic_Resource for which the provider reports no health status has no input Health_Signal, so its Health_State is Unknown (hall-model Requirement 4, criterion 9). Criterion 5 keeps such a Generic_Equipment item out of the Health_State of its Rack, so that Generic_Resources without a status do not turn Racks, Rows, and Data_Halls Unknown.

#### Acceptance Criteria

1. THE Generic_Extension SHALL declare for the Generic_Resource entity kind the Health_Signal status, with the values ok, warning, and fault, which a Cloud_Adapter reports where the provider reports a health status for the resource.
2. THE Generic_Extension SHALL declare a default Health_Rule that assigns Critical to a Generic_Resource that reports the status fault.
3. THE Generic_Extension SHALL declare a default Health_Rule that assigns Degraded to a Generic_Resource that reports the status warning.
4. THE Generic_Extension SHALL declare a default Health_Rule that assigns Healthy to a Generic_Resource that reports the status ok.
5. THE Generic_Extension SHALL declare for the Equipment_Kind Generic_Equipment the opt-out of hall-model Requirement 4, criterion 22, so that a Generic_Equipment item whose Generic_Resource reports no status counts toward the Health_State of no Rack and still shows the Health_State Unknown.
6. FOR ALL Generic_Resources and all values of the status, with no configured Health_Rule for the Generic_Resource entity kind, the Health_Aggregator SHALL assign the Health_State of exactly one of the default Health_Rules of criteria 2 to 4, or Unknown where the Generic_Resource reports no status (property).

### Requirement 4: Generic Resources from the Production Adapters

**User Story:** As an Administrator, I want Rackwalk to read every resource of my cloud account from the provider, so that the hall shows what the account holds without a list that I have to keep.

The criteria of this requirement name the Production_Adapter and apply to the Production_Adapter of each supported provider (administration Requirement 2) and of each provider that is added later. They state what the Generic_Extension's Provider_Support for each Production_Adapter reads from the provider. The table gives the source of each value for the supported providers. On Azure, the list of the resources comes from Azure Resource Manager and the zones of the resources come from Azure Resource Graph, because the list of Azure Resource Manager gives no zones. The query of Azure Resource Graph gives no Generic_Resource of its own: where Azure Resource Graph refuses the query, the Production_Adapter still reports every Generic_Resource of the list, and criterion 7 gives the Availability_Zone of each. Neither provider gives a health status in its list of resources, so on both providers every Generic_Resource has the Health_State Unknown (Requirement 3). A Production_Adapter reports no Generic_Resource of a type that the Cloud_Connection lists to be left out (hall-model Requirement 9, criterion 31).

| | AWS | Azure |
|---|---|---|
| List of the resources | the resources that AWS Resource Explorer lists for the account of the Cloud_Connection | the resources that Azure Resource Manager lists for the subscription of the Cloud_Connection |
| Identifier | Amazon Resource Name | resource ID |
| Name | the value of the Name tag or, without one, the last part of the Amazon Resource Name | resource name |
| Provider type | the resource type that AWS Resource Explorer gives, such as ec2:volume | the resource type, such as Microsoft.Compute/disks |
| Tags | the tags of the resource | the tags of the resource |
| Region | the Region of the resource, or global for a resource without a Region | the location of the resource, or global for a resource with the location global |
| Availability_Zone | none: every resource belongs to no single Availability_Zone | from the zones that Azure Resource Graph gives for the resource: the zone of a resource for which Azure Resource Graph gives exactly one zone, and the Availability_Zone named after the Region for every other resource, as for a VM without a zone |
| Status | not reported | not reported |
| The list of a Region is incomplete | where the account has no index of its own for AWS Resource Explorer in the Region | never |
| The zones cannot be read | never: AWS reads no zones | where Azure Resource Graph refuses the query for the zones of the resources |

#### Acceptance Criteria

1. WHERE the provider gives the Production_Adapter a list of the resources of the account, THE Production_Adapter SHALL include the generic resources feature in the Production_Adapter's Capability_Set.
2. WHERE the Production_Adapter's Capability_Set includes the generic resources feature, THE Production_Adapter SHALL report as one Generic_Resource each resource of the provider's list that the Production_Adapter reports as no VM and as no Extension entity, Component, or Link of another kind (hall-model Requirement 9, criterion 29).
3. THE Production_Adapter SHALL report for each Generic_Resource the identifier, the name, the provider type, the tags, the Region, and either the Availability_Zone or the statement that the Generic_Resource belongs to no single Availability_Zone, as the table gives (hall-model Requirement 9, criterion 12).
4. THE Production_Adapter SHALL report each Generic_Resource for which the provider gives no Region in a Region named global, so that these Generic_Resources appear in a Data_Hall of their own (hall-model Requirement 2, criterion 10, and Requirement 3, criterion 1).
5. THE Generic_Extension SHALL supply, for the Production_Adapter of each supported provider, a Provider_Support that covers the generic resources feature and reads the list of the resources and, where the table gives a source for them, the zones of the resources as the table gives (hall-model Requirement 9, criterion 28, and administration Requirement 2, criteria 7 and 13).
6. IF the list of the resources of a Region is incomplete, as the table gives, THEN THE Production_Adapter SHALL record for Administrators, with the Cloud_Connection and the Region, that the Generic_Resources of that Region may be incomplete (administration Requirement 1, criterion 18).
7. IF the Production_Adapter cannot read the zones of the resources, as the table gives, THEN THE Production_Adapter SHALL report each Generic_Resource of the list in the Availability_Zone named after the Generic_Resource's Region and record for Administrators, with the Cloud_Connection, that the zones of its Generic_Resources are missing from the data that the Production_Adapter reads, so that the Availability_Zones of those Generic_Resources may be wrong (administration Requirement 1, criterion 18).

### Requirement 5: Generic Visuals and Search

**User Story:** As an Operator, I want generic equipment to look different from servers and to say what kind of resource it is, and I want to find it by that kind and by its tags, so that I can tell a database from a disk without opening each unit.

#### Acceptance Criteria

1. THE Generic_Extension SHALL declare the appearance identifier generic-unit for the Equipment_Kind Generic_Equipment and the Overview_Map appearance identifier generic-rack for the Rack_Kind Generic_Rack (hall-model Requirement 8, criterion 23).
2. THE Rackwalk_Client SHALL provide the generic-unit appearance, which draws each Generic_Equipment item with a shape, pattern, or text cue on the front and on the rear that distinguishes Generic_Equipment from Host_Servers and VM_Servers without color perception, and with the provider type of the Generic_Resource as a label on the front (hall-view Requirement 1, criterion 10).
3. THE Rackwalk_Client SHALL provide the generic-rack Overview_Map appearance, which draws each Generic_Rack on the Overview_Map with a shape or pattern that differs from the shapes and patterns of Host_Racks and VM_Racks (hall-view Requirement 3, criterion 10).
4. THE Generic_Extension SHALL mark for display the provider type field of the entity kind Generic_Resource (hall-model Requirement 9, criterion 22).
5. THE Generic_Extension SHALL mark as search fields the provider type and tags fields of the entity kind Generic_Resource (hall-model Requirement 9, criterion 22, and Requirement 8, criterion 15).

### Requirement 6: Generic Simulation

**User Story:** As an Administrator, I want the Simulated_Adapter to generate generic resources, with and without a health status, so that I can demonstrate and test them without a real cloud.

The Generic_Extension's Extension_Declaration includes the simulation definition that this requirement states (hall-model Requirement 1, criteria 26 to 28). The Simulated_Adapter therefore includes the generic resources feature in the Simulated_Adapter's Capability_Set (hall-model Requirement 1, criterion 12). The counts of the table below are Simulated_Adapter settings of each Cloud_Connection for which the Simulated_Adapter is selected.

| Count | Default | Allowed range |
|---|---|---|
| Generic_Resources per Availability_Zone | 20 | 0 to 10,000 |
| Generic_Resources per Data_Hall that belong to no single Availability_Zone | 10 | 0 to 10,000 |
| Percentage of Generic_Resources without a status | 0 | 0 to 100 |

#### Acceptance Criteria

1. THE Generic_Extension SHALL declare in the simulation definition the counts of the table above, each with the table's default and allowed range (hall-model Requirement 1, criteria 26 and 28).
2. WHERE the Simulated_Adapter is selected, THE Simulated_Adapter SHALL generate, in each Data_Hall, as many Generic_Resources for each Availability_Zone as the count of Generic_Resources per Availability_Zone gives, and as many Generic_Resources that belong to no single Availability_Zone as the count for the Data_Hall gives.
3. WHERE the Simulated_Adapter is selected, THE Simulated_Adapter SHALL give the generated Generic_Resources, taken in turn, the provider types disk, database, load balancer, storage bucket, and queue.
4. WHERE the Simulated_Adapter is selected, THE Simulated_Adapter SHALL report no status for the percentage of the generated Generic_Resources that the count of Generic_Resources without a status gives, and report every other generated Generic_Resource with the status ok while no fault of criterion 5 changes that Generic_Resource.
5. WHERE the Simulated_Adapter is selected and a Fault_Rate is configured, THE Simulated_Adapter SHALL include resource faults among the faults of hall-model Requirement 1, criterion 8, where each resource fault sets the status of one generated Generic_Resource that reports a status to warning or to fault, so that the default Health_Rules rate that Generic_Resource Degraded or Critical.
6. WHERE the Simulated_Adapter is selected with one Region of 4 Availability_Zones and the counts 4,500 Generic_Resources per Availability_Zone and 2,000 Generic_Resources that belong to no single Availability_Zone, THE Simulated_Adapter SHALL generate one Data_Hall with 20,000 Generic_Resources, which is the generic scale of Requirement 7.
7. FOR ALL Simulated_Adapter settings within the allowed ranges with a Fault_Rate of 0 and a percentage of Generic_Resources without a status of 0, and all random seeds, with no configured Health_Rule for the Generic_Resource entity kind, the Health_Aggregator SHALL assign Healthy to every generated Generic_Resource (invariant).

### Requirement 7: Generic Scale

**User Story:** As an Operator, I want the hall to stay responsive when my account holds many resources besides VMs, so that showing everything does not make the hall unusable.

In this requirement, a Data_Hall is within the generic scale when the Data_Hall holds at most 2,000 Hosts, 20,000 VMs, and 20,000 Generic_Resources (product context, Assumption 7). While the Compute_Extension and the Generic_Extension are the only enabled Extensions, a Data_Hall within the generic scale is within the scale target of hall-model, which holds up to 2,000 Hosts and 20,000 VMs and, for all enabled Extensions together, up to 20,500 Equipment items of the Equipment_Kinds that Extensions declare, 4,000 Extension entities without Equipment, 130,000 Components, 25,000 Links, and 500,000 group memberships (hall-model Introduction). The Compute_Extension supplies the Hosts and VMs and declares no Component_Kind and no Link_Kind (hall-model Introduction). Generic_Equipment is the only Equipment_Kind that the Generic_Extension declares, each Generic_Resource is represented by one Generic_Equipment item, and the Generic_Extension declares no Component_Kind, no Link_Kind, and no Association_Kind (Requirement 1, criterion 5, and Requirement 2, criterion 1). Such a Data_Hall therefore holds, beside its Host_Servers and VM_Servers, at most 20,000 Equipment items, fewer than the 20,500 of the scale target, and no Extension entity without Equipment, no Component, no Link, and no group membership. The criteria below apply the performance criteria of the core specs at that scale and add no bound of their own. Additions to Confirm, item 9 records that no measurement supports the number yet.

#### Acceptance Criteria

1. WHILE the Compute_Extension and the Generic_Extension are the only enabled Extensions, WHEN a Rackwalk_Client requests the Layout and state of a Data_Hall within the generic scale, THE Rackwalk_Backend SHALL respond within the time that hall-model Requirement 7, criterion 1 gives.
2. WHILE the Compute_Extension and the Generic_Extension are the only enabled Extensions and every Data_Hall is within the generic scale, THE State_Sync SHALL deliver each update that holds the changes of Change_Events or of the read of one entity, Component, or Link on request within the time, and for the number of connected Users, that hall-model Requirement 7, criterion 2 gives, and each update that holds the changes of a full refresh within the time, and for the number of connected Users, that hall-model Requirement 7, criterion 3 gives.
3. WHILE the Compute_Extension and the Generic_Extension are the only enabled Extensions, THE Hall_Renderer SHALL meet, for each Data_Hall within the generic scale, the frame rate, the time to a navigable Hall_View, and the time to show changes that hall-view Requirement 8, criteria 1 to 3 give.
4. WHILE the Compute_Extension and the Generic_Extension are the only enabled Extensions, THE Fallback_View SHALL meet, for each Data_Hall within the generic scale, the load, update, and expansion times that fallback-view Requirement 6, criteria 1 to 4 give.

### Requirement 8: Pluggability Check

**User Story:** As an Administrator, I want to turn the generic resources off without side effects, so that I can keep an account with very many resources usable until I know what I want to see.

The Generic_Extension takes effect through the Generic_Extension's Extension_Declaration, the Generic_Extension's Provider_Support, and the appearances of Requirement 5, using the core extension points that the Dependencies, items 1 to 8 list.

#### Acceptance Criteria

1. FOR ALL data that Cloud_Adapters report, Layout_Definitions, and Previous_Layouts, with the Generic_Extension disabled, the Layout SHALL equal the Layout with the Generic_Extension enabled without the Generic_Equipment, without the Generic_Racks, and without each Row that held only Generic_Racks (hall-model Requirement 9, criterion 19) (model-based property).
2. WHILE the Generic_Extension is disabled, THE Inventory_Service SHALL include no Generic_Resource in any Inventory (hall-model Requirement 9, criterion 11).
3. THE Generic_Extension SHALL take effect only through the Generic_Extension's Extension_Declaration, the Generic_Extension's Provider_Support, the appearances of Requirement 5, and the core extension points that the Dependencies list.
