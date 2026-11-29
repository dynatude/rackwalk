# Requirements Document

## Introduction

This spec covers the Fallback_View: the 2D presentation of the Data_Halls in the Rackwalk_Client for browsers without WebGL 2 and for Users who cannot use the Hall_View. It covers:

- showing the Fallback_View when the browser lacks WebGL 2, and offering the Fallback_View when the Hall_Renderer frame rate is low;
- the View_Toggle between the Hall_View and the Fallback_View, and the current Data_Hall of the Fallback_View;
- the hierarchy of Data_Halls, Rows, Racks, and Equipment of every Equipment_Kind in the Fallback_View, with Rack_Kinds, Equipment_Kinds, Health_States, Power_States, the fields marked for display, and the Hosting_Associations of Hosts and VMs;
- the generic entries of Components, Links, and Extension entities without Equipment, including Group_Entities and their members, and the relationships of every other Association_Kind;
- selecting a Hall_Item or a Group_Entity in the Fallback_View, the Associated_Items of the Selected_Item, the members of the Selected_Group_Entity, the Clear_Selection_Control, and the controls that move keyboard focus to the entries of related Hall_Items;
- the View_Layer_Control and what each View_Layer shows and hides in the Fallback_View;
- the Operations, including the Operations that Extensions declare, and the Confirmation_Dialog in the Fallback_View, and the Notification_Center notifications;
- the Stale_Indicator, the Unavailable_Banner, the Disconnected_Banner, and the time of the last successful refresh in the Fallback_View;
- live updates of every Hall_Item in the Fallback_View, and keyboard focus during those updates;
- the load, expansion, and update times of the Fallback_View at the scale target;
- the details of Hosts, VMs, Extension entities, and Components, Operation progress, Critical notifications, the Health_Summary counts, search, and the Next_Issue_Control in the Fallback_View;
- the equivalence of the Fallback_View and the Hall_View for each Data_Hall;
- WCAG 2.1 Level AA conformance of the Fallback_View.

This spec builds on hall-view (#[[file:.kiro/specs/hall-view/requirements.md]]) and vm-operations (#[[file:.kiro/specs/vm-operations/requirements.md]]). hall-view builds on hall-model (#[[file:.kiro/specs/hall-model/requirements.md]]), and vm-operations builds on hall-view and access-and-audit (#[[file:.kiro/specs/access-and-audit/requirements.md]]). hall-model provides the Extension entities, Components, Links, and Association_Kind relationships of every enabled Extension and the parts of the Extension_Declarations that the Fallback_View presents (hall-model Requirement 8, criteria 19 to 24, and Requirement 9, criteria 21 and 22). This spec is the last core spec in the build order of the spec map, and only network-topology follows it. The product overview, the spec map, the Extension model, the assumptions, and the shared glossary are in #[[file:.kiro/steering/rackwalk-product.md]].

In this spec, as in hall-view, an entity is a Host, a VM, or an Extension entity, the Equipment of an entity is the Equipment item that represents the entity, and the Equipment of a Component is the Equipment of the entity that the Component belongs to. An Extension entity of a kind that no Equipment_Kind represents, such as a Group_Entity, has no Equipment. As in hall-model, a Data_Hall within the scale target holds up to 2,000 Hosts and 20,000 VMs and, for the enabled Extensions other than the Compute_Extension together, up to 20,500 Equipment items of the Equipment_Kinds that those Extensions declare, 4,000 Extension entities without Equipment, 130,000 Components, 25,000 Links, and 500,000 group memberships (hall-model Introduction). As in vm-operations, the target of an Operation is the entity or Component that the Operation changes, and the details of a target are, in this spec, the details that View_Details shows on the target's entry (Requirement 7).

In this spec, the entry of a Hall_Item or an Extension entity is the place in the hierarchy where the Fallback_View presents it. The entry of an Equipment item is under the entry of the Rack that holds the Equipment item (Requirement 3, criterion 3). The entry of a Component is under the entry of the Component's Equipment, in the group of the Component's Panel_Face (Requirement 3, criterion 15). A Link has two entries, one under the entry of each of the two Components that the Link connects (Requirement 3, criterion 16). The entry of an Extension entity without Equipment is in the section of the entity's kind under the entry of the entity's Data_Hall (Requirement 3, criterion 19). The entry of a target is the entry of the target's Equipment for a target that is an entity, and the entry of the Component for a target that is a Component. The entries of Racks and Group_Entities are expanded or collapsed by the User. While a Rack entry is collapsed, the Fallback_View may leave out the entries of the Components of the Rack's Equipment items and the entries of the Links listed under them; the entries of the Rack's Equipment items stay shown. While a Group_Entity entry is collapsed, the Fallback_View may leave out the members listed under it. Search results and the controls that move keyboard focus to the entry of a Component expand the Rack entry that holds that entry (Requirement 3, criterion 21).

No criterion in this spec names an Extension or a kind that an Extension declares. Every criterion that names Equipment, Components, Links, Rack_Kinds, Equipment_Kinds, Component_Kinds, Link_Kinds, Association_Kinds, Extension entities, or Group_Entities applies to the kinds of every enabled Extension, so that an Extension needs no 2D presentation of its own. The network-topology spec defines the first Extension, the Network_Extension.

This spec adds the Fallback_View to parts that earlier specs introduce:

- **Selection** (hall-view). hall-view Requirement 5 defines the Selected_Item, the Selected_Group_Entity, the Association_Highlight, and the Association_Panel for a Hall_Item that the User selects by pointer, by keyboard, or from a search result, and for a Group_Entity that the User selects from a search result or from the details of a Component (hall-view Requirement 5, criteria 1, 18, 19, and 25). Requirement 1 adds selection in the Fallback_View, which is the part of the shared selection model that hall-view leaves out. A Hall_Item or a Group_Entity selected in the Fallback_View becomes the Selected_Item or the Selected_Group_Entity in place of any previous selection, as in the Hall_View, and the Fallback_View marks its entries (Requirement 1, criteria 1, 7, and 14). While the Hall_View is shown, the other criteria of hall-view Requirement 5 apply to that selection in the same way. In the Fallback_View, the Fallback_View itself lists the Associated_Items of the Selected_Item, grouped by Association_Kind and Link_Kind, and the members of the Selected_Group_Entity, with the values that the Association_Panel shows in hall-view Requirement 5, criteria 7 to 11, 24, and 28 (Requirement 1, criteria 2 to 6, 13, and 15), and offers the Clear_Selection_Control (Requirement 1, criteria 8 and 9). The Fallback_View also updates these lists at State_Sync updates, clears the selection on Escape, when the selected item is removed, and when the User turns off the View_Layer of a selected Link or Group_Entity, as the Hall_Renderer does under hall-view Requirement 5, criteria 12 to 14, 31, and 32 (Requirement 1, criteria 10 to 12, 16, and 17). hall-view Requirement 5, criterion 26 names the Rackwalk_Client, so it also turns on the View_Layer of a Group_Entity that becomes the Selected_Group_Entity in the Fallback_View. The View_Toggle keeps the selection (Requirement 3, criterion 2), so an item selected in one view stays selected in the other view. In the Fallback_View, the hierarchy shows the Hosting_Associations of every Host and VM (Requirement 3, criteria 4, 12, and 13), the Links of every Component, the relationships of the other Association_Kinds, and the members of every Group_Entity (Requirement 3, criteria 16 to 20), and a control beside each listed item moves keyboard focus to the entry of that item in the hierarchy (Requirement 1, criteria 4 and 13, and Requirement 3, criteria 5 and 17). In the Hall_View, the Go_To_Control of the Association_Panel moves the camera instead (hall-view Requirement 5, criterion 9).
- **Components, Links, and View_Layers** (hall-view). hall-view Requirement 10 draws the Components and Links of each View_Layer, and hall-view Requirement 4, criteria 13 to 16 and 20 show the Components of each Equipment item on its panels and in its details whatever View_Layers are on. Requirement 3, criteria 14 to 22 present Extension Equipment, Components, Links, and Extension entities without Equipment through generic entries, and Requirement 13 offers the View_Layer_Control in the Fallback_View and hides the Links and Association_Kind relationships of each View_Layer that is off, while Components stay listed under their Equipment. hall-view Requirement 10, criteria 13 to 15 and Requirement 9, criterion 11 name the Rackwalk_Client, so they also turn, store, and restore each View_Layer and support keyboard operation of the View_Layer_Control in the Fallback_View, and one stored state of each View_Layer applies in both views.
- **Low frame rate** (hall-view). hall-view Requirement 8, criterion 4 offers the User the Reduced_Detail_Mode when the Hall_Renderer frame rate stays below 20 frames per second for 10 consecutive seconds. Requirement 2 offers the Fallback_View under the same condition, which is the part of the original criterion that hall-view leaves out. Accepting the offer switches views as the View_Toggle does (Requirement 2, criterion 2).
- **Stale, Unavailable, and Disconnected status** (hall-view). hall-view Requirement 6, criteria 4, 5, 7, and 8, and hall-view Requirement 7 show and remove the Stale_Indicator, the Unavailable_Banner, the Disconnected_Banner, and the time of the last successful refresh in the Hall_View. Requirement 4 shows and removes them in the Fallback_View under the same conditions, so that Users who run Operations in the Fallback_View see the same warnings about outdated data.
- **Operations, Confirmation_Dialog, and Notification_Center** (vm-operations). Requirement 3, criterion 6 offers in the Fallback_View the same Operations and Confirmation_Dialog as the Front_Panel of each Equipment item, including the Extension Operations of Extension entities (vm-operations Requirement 2, criterion 4), and the same Notification_Center notifications and list of the User's Operations as the Hall_View. Requirement 3, criterion 22 and Requirement 7, criterion 12 offer the Extension Operations of each Component on the Component's entry and in its details, as the panel of the Component and the Component's details do (vm-operations Requirement 2, criteria 5 and 6), with the Confirmation_Dialog of vm-operations Requirement 4, criterion 9. vm-operations defines them so that this spec can refer to them, and this spec does not repeat them: the rule for offered Operations (vm-operations Requirement 2, criterion 3), the validation of Operation requests (vm-operations Requirement 3), the Confirmation_Dialog (vm-operations Requirement 4), and the Operation notifications and the list of the User's Operations in the Notification_Center (vm-operations Requirement 5, criteria 5, 7, 10, and 11). The Rackwalk_Backend handles an Operation requested in the Fallback_View in the same way as an Operation requested on a Front_Panel. The Operation_Service validates the request (vm-operations Requirement 3), submits the Operation with the User's Cloud_Identity, so that the provider authorizes and records it (vm-operations Requirement 6), and tracks the Operation_Status (vm-operations Requirement 5, criteria 3, 4, 6, 9, and 18 to 20), and the Operation error handling of vm-operations Requirement 7 applies. Requirement 8 shows in the Fallback_View the same Operation progress as the panels and details of the Hall_View, including the pending values of Extension Operations (vm-operations Requirement 5, criteria 1, 2, 8, and 15).
- **Live updates** (hall-view). hall-view Requirement 6, criteria 1 to 3, 10, 11, and 13 apply State_Sync updates of every Hall_Item, Association_Kind relationship, and Group_Entity membership in the Hall_View. Requirement 5 applies them in the Fallback_View, keeps keyboard focus in place, and clears the Selected_Item or the Selected_Group_Entity when its Data_Hall is removed.
- **Performance** (hall-view). Requirement 6 gives the Fallback_View, at the scale target, the load time and update time that hall-view Requirement 8, criteria 2 and 3 give the Hall_View, and bounds the time to expand a Rack entry or a Group_Entity entry.
- **Hall_View parity** (hall-view, vm-operations). Requirements 7 to 12 offer in the Fallback_View the details of View_Details and of Components and Extension entities (hall-view Requirement 2, criterion 9, and Requirement 4), the Operation progress of the panels (vm-operations Requirement 5), the Critical notifications and the Health_Summary counts (hall-view Requirement 3), search, and the Next_Issue_Control (hall-view Requirement 2). Additions to Confirm, item 10 marks these requirements as additions that can be dropped.
- **Cloud_Identities** (access-and-audit, vm-operations). Every signed-in User sees every Data_Hall (access-and-audit Requirement 2, criterion 4), so the hierarchy holds every Data_Hall of the Data_Hall list. The control that starts the Cloud_Sign_In, the name of the Cloud_Identity, and the Operations that the provider does not permit (vm-operations Requirement 2, criteria 7 to 9) appear on the entries of the Fallback_View as they do on the panels of the Hall_View (Requirement 3, criteria 6 and 22). The Fallback_View asks for the Operation_Permissions of a target when keyboard focus or the pointer reaches the target's entry (Requirement 3, criterion 23), because asking for every entry of a Data_Hall would send one request to the provider for each of them.

Other specs own the related parts that this spec leaves out:

- **hall-model**: the Inventory, the Layout, the Health_State model, the loading and checking of Extension_Declarations, and the backend side of live updates, which provide the data that the Fallback_View presents.
- **hall-view**: the Hall_View, including 3D rendering of Hall_Items of every kind and of the View_Layers, navigation and search, at-a-glance health visuals, Critical notifications, the Front_Panels, the Rear_Panels, and the details of Hosts, VMs, Extension entities, and Components, selection by pointer, by keyboard, and from a search result, the Association_Highlight and the Association_Panel, the client side of live updates, the Reduced_Detail_Mode, and keyboard and screen reader support in the Hall_View.
- **access-and-audit**: sign-in, the Roles and the Permission_Matrix, the Cloud_Sign_In and the credentials of each Cloud_Identity, and the Audit_Log.
- **vm-operations**: all Operations, including the Operations that Extensions declare, the rule for offered Operations, the validation of Operation requests, the Confirmation_Dialog, Operation progress and results, the Operation notifications and the list of the User's Operations, the submission of each Operation with the User's Cloud_Identity, the Operation_Permissions, and Operation error handling.
- **administration**: Cloud_Connection management, the Production_Adapters for the supported providers, Layout_Definition files, and Topology_Definition files.
- **network-topology**: the Network_Extension, the first Extension. Its Extension_Declaration declares the kinds, fields, search fields, View_Layer, and Operations that this spec presents through the generic criteria.

### Dependencies

Earlier drafts of this spec listed behavior of hall-model, hall-view, and access-and-audit that no criterion stated. The following criteria now cover those items. This spec adds no backend criteria.

- **Hall data**: hall-model Requirement 8, criteria 1 to 15 and 19 to 22. The Data_Hall list holds each Data_Hall's Health_State (criterion 1). The Layout and state response holds every Row and Rack with the Rack's Rack_Kind, every Equipment item with its Equipment_Kind, Rack, and Rack_Slots (criterion 2), the Health_State of the Data_Hall and of every Row, Rack, Equipment item, entity, Component, and Link, with the recorded reasons (criterion 5), each Component with its name, Component_Kind, Panel_Face, entity, and declared fields (criterion 19), each Link with its two Components and declared fields (criterion 20), each relationship of an Association_Kind that an Extension declares (criterion 21), and each Extension entity with its kind and declared fields (criterion 22). The State_Sync updates carry each change of these values (criteria 8 and 13).
- **Parts of the Extension_Declarations**: hall-model Requirement 8, criterion 23 returns with the Data_Hall list the names of the kinds of each enabled Extension, the fields of each kind with their labels, the fields marked for display (hall-model Requirement 9, criterion 22), the Panel_Face of each Component_Kind and whether it counts toward the Health_State of its Equipment, the Association_Kinds declared as membership in a group entity with the entity kind of the group entity, the name of the View_Layer, and the Operations with the parts that the Confirmation_Dialog and the pending values need. Requirement 3, criteria 3 and 14 to 22, Requirement 7, criteria 8 to 12, Requirement 8, and Requirement 13 use these values.
- **Group_Entity memberships**: hall-model Requirement 9, criterion 21 and Requirement 8, criterion 21 carry the group entities of each member in the hall data and the State_Sync updates. Requirement 1, criterion 15, Requirement 3, criterion 20, Requirement 5, criterion 9, and Requirement 7, criterion 10 use them.
- **Search data**: hall-model Requirement 8, criteria 15 and 24 provide the Search_Service with every entity and Component and the values of the declared search fields, which Requirement 11 shows through hall-view Requirement 2, criterion 6.
- **Capability_Set**: hall-model Requirement 8, criterion 6, which the rule for offered Operations needs (vm-operations Requirement 2, criterion 3), together with the features of each Extension Operation and of each kind, which hall-model Requirement 8, criterion 23 returns, for Extension Operations.
- **The User's Cloud_Identity and Operation_Permissions**: access-and-audit Requirement 3, criterion 9, which tells the Rackwalk_Client for each Cloud_Connection whether the User has connected a Cloud_Identity, and vm-operations Requirement 6, criteria 4 to 6, which give the Operation_Permissions that the rule for offered Operations needs.
- **Submitted and In_Progress Operations**: vm-operations Requirement 5, criterion 17, which puts these Operations in the hall data, and criterion 15, which reports the Pending Power_State and the pending values of Extension Operations. The hall-model Introduction now refers to vm-operations Requirement 5, criteria 15 and 16.
- **Selection while the Hall_View is not shown**: Requirement 1 of this spec, in which the Fallback_View itself selects and clears the Selected_Item and the Selected_Group_Entity, lists the Associated_Items and the members, and keeps the selection current at State_Sync updates.
- **View_Layer states and recorded reasons in the Rackwalk_Client**: hall-view Requirement 10, criteria 13 to 15 turn each View_Layer on or off, store its state in the Rackwalk_Settings, and restore it, hall-view Requirement 5, criterion 26 turns on the View_Layer of a Selected_Group_Entity, and hall-view Requirement 4, criterion 19 names the entity or Component that determines the Health_State of an Equipment item in its recorded reason. These criteria name the Rackwalk_Client and therefore also apply in the Fallback_View.

One item was open in an earlier draft and is now covered:

1. **Data_Halls open in the Fallback_View** (covered). The Fallback_View can show the Rows, Racks, and Equipment items of more than one Data_Hall (Requirement 4, criterion 7, and Requirement 5), and the Fallback_View's current Data_Hall, whose Health_Summary counts Requirement 10 shows, can be a Data_Hall whose entry the User has not opened (Requirement 3, criterion 9). The hall-model Introduction counts each of these Data_Halls as open, and hall-model Requirement 8, criterion 12 sends every change to the Layout and state of each Data_Hall that the Rackwalk_Client has open, including the changes to its Components, Links, and Association_Kind relationships, also while the Fallback_View leaves out the entries of collapsed Racks. Requirement 5, criterion 8 of this spec reports these Data_Halls to the Rackwalk_Backend.

### Additions to Confirm

The Additions to Confirm of this spec, items 1 to 40, are in `.kiro/specs/fallback-view/decisions.md`, under the item numbers that this spec and the other specs cite. Each item records behavior that was added or chosen while these requirements were written, names the criteria that state it, and gives the reason. The items titled "(user decision)" record decisions of the user. The user marked items 1 to 39 as reviewed on 2026-11-25. Item 40 was added on 2026-11-27. Each item can still be revised. The criteria below are complete without the items.

## Glossary

Shared terms are defined in #[[file:.kiro/steering/rackwalk-product.md]]. The term below is new in this spec and also appears in the shared glossary.

- **View_Toggle**: The on-screen control that switches the Rackwalk_Client between the Hall_View and the Fallback_View.

## Requirements

### Requirement 1: Selection in the Fallback View

**User Story:** As an Operator, I want a host, a VM, other equipment, a component, a link, or a group such as a network that I select in the Fallback_View to become the selection, as in the Hall_View, so that the selection and the items it relates to carry over when I switch views.

#### Acceptance Criteria

1. WHEN the User selects a Hall_Item in the Fallback_View, THE Fallback_View SHALL make that Hall_Item the Selected_Item in place of any previous Selected_Item or Selected_Group_Entity and mark each entry of that Hall_Item in the hierarchy.
2. WHILE a Host_Server is the Selected_Item, THE Fallback_View SHALL list every VM that the Host runs with the VM name, Power_State, the VM_Server's Health_State, Row, Rack, and Rack_Slot.
3. WHILE a VM_Server is the Selected_Item, THE Fallback_View SHALL show the name of the Host that runs the VM with the Host_Server's Health_State, Row, Rack, and Rack_Slot.
4. THE Fallback_View SHALL offer, beside each VM listed under criterion 2 and each Host shown under criterion 3, a control that moves keyboard focus to the entry of that VM's VM_Server or that Host's Host_Server in the hierarchy while the Selected_Item stays unchanged.
5. IF the Host of the Selected_Item runs no VMs, THEN THE Fallback_View SHALL state, in place of the list of criterion 2, that the Host runs no VMs.
6. IF the Inventory reports no Host for the VM of the Selected_Item, THEN THE Fallback_View SHALL state, in place of the Host values of criterion 3, that no Host is reported for the VM.
7. WHEN the Rackwalk_Client switches from the Hall_View to the Fallback_View while a Hall_Item is the Selected_Item or a Group_Entity is the Selected_Group_Entity, THE Fallback_View SHALL mark each entry of that Hall_Item or the entry of that Group_Entity in the hierarchy.
8. THE Fallback_View SHALL offer the Clear_Selection_Control.
9. WHEN the User activates the Clear_Selection_Control in the Fallback_View, THE Fallback_View SHALL clear the Selected_Item and the Selected_Group_Entity and remove the marks of criteria 1, 7, and 14.
10. WHEN a State_Sync update changes a Hosting_Association, adds, changes, or removes a relationship of another Association_Kind, adds, changes, or removes a Link, or changes the Group_Entities of which a Hall_Item is a member, THE Fallback_View SHALL update the Associated_Items listed under criteria 2, 3, and 13 and the members listed under criterion 15 at that State_Sync update.
11. WHILE no dialog, such as the Confirmation_Dialog, and no details (Requirement 7) are open, WHEN the User presses Escape in the Fallback_View, THE Fallback_View SHALL clear the Selected_Item and the Selected_Group_Entity and remove the marks of criteria 1, 7, and 14.
12. IF the entity that the Selected_Item represents, the Component or Link that is the Selected_Item, or the Selected_Group_Entity is removed from the Inventory, THEN THE Fallback_View SHALL clear the Selected_Item or the Selected_Group_Entity.
13. WHILE a Hall_Item is the Selected_Item, THE Fallback_View SHALL list each Associated_Item that hall-view Requirement 5, criteria 20 to 23 relate to the Selected_Item, under the Association_Kind or Link_Kind that relates the Associated_Item to the Selected_Item, with the values that the Association_Panel shows for that Associated_Item (hall-view Requirement 5, criterion 24) and, in place of the Go_To_Control of each Equipment item or Component, a control that moves keyboard focus to the entry of that Equipment item or Component in the hierarchy while the Selected_Item and the Selected_Group_Entity stay unchanged.
14. WHEN the User selects a Group_Entity in the Fallback_View, THE Fallback_View SHALL make that Group_Entity the Selected_Group_Entity in place of any Selected_Item or previous Selected_Group_Entity and mark the entry of that Group_Entity in the hierarchy.
15. WHILE a Group_Entity is the Selected_Group_Entity, THE Fallback_View SHALL show the Group_Entity's name and kind and list every member of the Group_Entity in the Group_Entity's Data_Hall under the Association_Kind through which the member belongs to the Group_Entity, with the values and controls that criterion 13 gives for an Associated_Item (hall-view Requirement 5, criterion 28).
16. WHILE a Link is the Selected_Item, WHEN the User turns off the View_Layer of the Extension that declares the Link's Link_Kind, THE Fallback_View SHALL clear the Selected_Item and remove the marks of criteria 1 and 7.
17. WHILE a Group_Entity is the Selected_Group_Entity, WHEN the User turns off the View_Layer of the Extension that declares an Association_Kind through which Hall_Items belong to that Group_Entity, THE Fallback_View SHALL clear the Selected_Group_Entity and remove the marks of criteria 7 and 14.

### Requirement 2: Fallback View at Low Frame Rate

**User Story:** As an Operator whose laptop cannot draw the hall smoothly, I want Rackwalk to offer the Fallback_View, so that I can keep working when walking the hall is not practical.

#### Acceptance Criteria

1. IF the Hall_Renderer frame rate stays below 20 frames per second for 10 consecutive seconds, THEN THE Hall_Renderer SHALL offer the User the Fallback_View.
2. WHEN the User accepts the offer of criterion 1, THE Rackwalk_Client SHALL switch from the Hall_View to the Fallback_View as the View_Toggle does (Requirement 3, criterion 2), keeping the current Data_Hall, the Selected_Item, and the Selected_Group_Entity.

### Requirement 3: Accessible Fallback View

**User Story:** As a User who cannot use the Hall_View, I want an accessible alternative with the same information and controls, so that I can do my job with any supported browser or assistive technology.

#### Acceptance Criteria

1. IF the browser lacks WebGL 2 support, THEN THE Rackwalk_Client SHALL show the Fallback_View and a message stating that the Hall_View requires WebGL 2.
2. WHEN the User activates the View_Toggle, THE Rackwalk_Client SHALL switch between the Hall_View and the Fallback_View while keeping the current Data_Hall (criteria 9 and 10 in the Fallback_View), the Selected_Item, and the Selected_Group_Entity.
3. THE Fallback_View SHALL present the hierarchy of Data_Halls, Rows, Racks, and Equipment, with the entry of each Equipment item under the entry of the Rack that holds the Equipment item, labeling each Rack with the Rack's Rack_Kind and each Equipment item with the Equipment item's Equipment_Kind and the name of the entity that the Equipment item represents, with the Health_State of each Data_Hall, Row, Rack, and Equipment item and, for VM_Servers, the Power_State.
4. THE Fallback_View SHALL show, for each Host_Server, the VMs that the Host runs, and, for each VM_Server, the Host that runs the VM.
5. THE Fallback_View SHALL offer, beside each VM and each Host listed under criterion 4, a control that moves keyboard focus to the entry of that VM's VM_Server or that Host's Host_Server in the hierarchy while the Selected_Item and the Selected_Group_Entity stay unchanged.
6. THE Fallback_View SHALL offer, on the entry of each Equipment item, the same Operations, control that starts the Cloud_Sign_In, name of the Cloud_Identity, and Confirmation_Dialog as that Equipment item's Front_Panel (vm-operations Requirement 2, criteria 1 to 4 and 7 to 9, and Requirement 4), and show the Notification_Center with the same notifications and list of the User's Operations as in the Hall_View.
7. THE Fallback_View SHALL show, for every Inventory and each Data_Hall, with every View_Layer on and every Rack entry and Group_Entity entry of that Data_Hall expanded, the same Rows, Racks, Equipment items, Components, and Links, the same Rack_Kinds and Equipment_Kinds, the same Health_States of Racks, Equipment items, Components, and Links, the same Power_States of VM_Servers, and the same Hosting_Associations and relationships of every other Association_Kind as the Hall_View shows while that Data_Hall is the current Data_Hall and every View_Layer is on (model-based property).
8. THE Fallback_View SHALL conform to WCAG 2.1 Level AA.
9. WHEN the User opens a Data_Hall in the Fallback_View, or keyboard focus moves to the entry of a Data_Hall or to an entry or control under that Data_Hall's entry, THE Fallback_View SHALL make that Data_Hall the current Data_Hall.
10. WHEN the User selects, in the Fallback_View, a Hall_Item or a Group_Entity of a Data_Hall other than the current Data_Hall, THE Fallback_View SHALL make the Data_Hall of that Hall_Item or Group_Entity the current Data_Hall.
11. IF the browser lacks WebGL 2 support, THEN THE Rackwalk_Client SHALL show the View_Toggle as unavailable, stating that the Hall_View requires WebGL 2.
12. IF a Host runs no VMs, THEN THE Fallback_View SHALL state, in place of the VMs of criterion 4, that the Host runs no VMs.
13. IF the Inventory reports no Host for a VM, THEN THE Fallback_View SHALL state, in place of the Host of criterion 4, that no Host is reported for the VM.
14. THE Fallback_View SHALL show, on the entry of each Equipment item that represents an Extension entity, the label and value of each field that the Extension_Declaration marks for display for the Extension entity's kind.
15. WHILE the entry of a Rack is expanded, THE Fallback_View SHALL list under the entry of each Equipment item in that Rack the entries of the Equipment item's Components, in one group for each Panel_Face labeled with that Panel_Face, each entry with the Component_Kind, the Component's name, the Component's Health_State, and the label and value of each field that the Extension_Declaration marks for display for the Component_Kind.
16. WHILE the View_Layer of the Extension that declares a Link's Link_Kind is on, THE Fallback_View SHALL list an entry of the Link under the entry of each of the two Components that the Link connects, with the Link_Kind, the Link's Health_State with the recorded reason of a Degraded, Critical, or Unknown Health_State, the label and value of each field that the Extension_Declaration marks for display for the Link_Kind, the name and Component_Kind of the other Component that the Link connects, and the kind and name of that other Component's entity with the Row, Rack, and Rack_Slots of that other Component's Equipment.
17. THE Fallback_View SHALL offer, in each entry of a Link (criterion 16), beside the other Component and beside that other Component's Equipment, a control that moves keyboard focus to the entry of that Component or of that Equipment item while the Selected_Item and the Selected_Group_Entity stay unchanged.
18. WHILE the View_Layer of the Extension that declares an Association_Kind not declared as membership in a group entity is on, THE Fallback_View SHALL list under the entry of each Hall_Item, under the name of that Association_Kind, every Hall_Item that a relationship of that Association_Kind relates to that Hall_Item, with the values and controls that Requirement 1, criterion 13 gives for an Associated_Item.
19. THE Fallback_View SHALL present under the entry of each Data_Hall one section for each kind of Extension entity without Equipment of which the Data_Hall holds at least one Extension entity, labeled with the kind's name, with an entry for each such Extension entity that shows the Extension entity's name, Health_State, and the label and value of each field that the Extension_Declaration marks for display for the kind.
20. WHILE the entry of a Group_Entity is expanded and the View_Layer of the Extension that declares an Association_Kind through which Hall_Items belong to that Group_Entity is on, THE Fallback_View SHALL list under that entry, under the name of that Association_Kind, every member of the Group_Entity in the Group_Entity's Data_Hall that belongs to the Group_Entity through that Association_Kind, with the values and controls that Requirement 1, criterion 13 gives for an Associated_Item.
21. WHEN a control or a search result in the Fallback_View moves keyboard focus to the entry of a Component under a Rack entry that is collapsed, THE Fallback_View SHALL expand that Rack entry and move keyboard focus to the entry of the Component.
22. THE Fallback_View SHALL offer, on the entry of each Component, the same Extension Operations and Confirmation_Dialog as the panel of that Component in the Hall_View (vm-operations Requirement 2, criteria 3, 5, and 7 to 9, and Requirement 4, criterion 9).
23. WHEN keyboard focus or the pointer reaches the entry of an Equipment item or of a Component, or the User opens the details of that entry, THE Fallback_View SHALL ask for the Operation_Permissions of that entry's target (vm-operations Requirement 6, criterion 5), as a panel that enters Interactive_Mode does in the Hall_View.

### Requirement 4: Stale, Unavailable, and Disconnected Status in the Fallback View

**User Story:** As an Operator who runs Operations in the Fallback_View, I want to see when the displayed data is out of date, when a Cloud_Connection is unavailable, and when the Rackwalk_Client has lost its connection, so that I do not act on outdated information.

#### Acceptance Criteria

1. IF the last successful refresh for a Cloud_Connection is older than the Staleness_Threshold, THEN THE Fallback_View SHALL show the Stale_Indicator on the entry of every Data_Hall of that Cloud_Connection.
2. WHEN the Rackwalk_Client receives a Cloud_Connection_Status showing that the last successful refresh of a Cloud_Connection is no older than the Staleness_Threshold, THE Fallback_View SHALL remove the Stale_Indicator from the entry of every Data_Hall of that Cloud_Connection.
3. WHILE read requests to a Cloud_Connection are failing, THE Fallback_View SHALL keep showing the last known Inventory and Power_States for the Data_Halls of that Cloud_Connection, with the time of the last successful refresh on the entry of each of those Data_Halls.
4. IF a Cloud_Connection is marked Unavailable, THEN THE Fallback_View SHALL show the Unavailable_Banner naming the Cloud_Connection on the entry of every Data_Hall of that Cloud_Connection.
5. WHEN the Rackwalk_Client receives a Cloud_Connection_Status showing that the Unavailable mark of a Cloud_Connection is cleared, THE Fallback_View SHALL remove the Unavailable_Banner from the entry of every Data_Hall of that Cloud_Connection.
6. IF the Rackwalk_Client loses the connection to the Rackwalk_Backend, THEN THE Fallback_View SHALL show the Disconnected_Banner.
7. WHEN the Rackwalk_Client reconnects to the Rackwalk_Backend, THE Fallback_View SHALL remove the Disconnected_Banner after the State_Sync has reloaded the Data_Hall list and then the Layout and state of every Data_Hall whose Rows, Racks, or Equipment items the Fallback_View shows.
8. WHEN the Fallback_View shows or removes the Stale_Indicator, the Unavailable_Banner, or the Disconnected_Banner, THE Fallback_View SHALL announce the change through the Screen_Reader_Live_Region.

### Requirement 5: Live State Updates in the Fallback View

**User Story:** As an Operator who works in the Fallback_View, I want the hierarchy to show the current state of my cloud without losing my place, so that I act on accurate information.

#### Acceptance Criteria

1. WHEN a State_Sync update carries state that differs from the displayed state, including changed relationships of any Association_Kind, THE Fallback_View SHALL update the affected entries of the hierarchy, with their Health_States, Power_States, fields, Links, Hosting_Associations, and relationships of every other Association_Kind, and the Associated_Items and members listed under Requirement 1, criteria 2, 3, 13, and 15, without reloading the hierarchy.
2. WHEN an entity, a Component, or a Link is added to or removed from the Inventory, THE Fallback_View SHALL add or remove, at the next State_Sync update, the entry of that entity's Equipment item or, for an Extension entity without Equipment, the entry of that Extension entity, the entry of that Component, or the entries of that Link.
3. WHEN the Layout of a Data_Hall changes, THE Fallback_View SHALL show the updated Layout in the hierarchy at the next State_Sync update.
4. WHEN the Fallback_View applies a State_Sync update that keeps the entry or control that has keyboard focus, THE Fallback_View SHALL keep keyboard focus on that entry or control.
5. IF a State_Sync update removes the entry or control that has keyboard focus, THEN THE Fallback_View SHALL move keyboard focus to the innermost remaining entry that contained the removed entry or control, or to the hierarchy when no such entry remains.
6. WHEN a Data_Hall is added to or removed from the Data_Hall list, or the name of a Data_Hall's Cloud_Connection changes, THE Fallback_View SHALL update the Data_Hall entries of the hierarchy at the next State_Sync update, removing every entry under a removed Data_Hall's entry together with the Data_Hall's entry.
7. IF the Data_Hall of the Selected_Item or of the Selected_Group_Entity is removed from the Data_Hall list, THEN THE Fallback_View SHALL clear the Selected_Item or the Selected_Group_Entity and announce the removal, naming that Data_Hall, through the Screen_Reader_Live_Region.
8. WHEN the Fallback_View starts or stops showing the Rows, Racks, or Equipment items of a Data_Hall, or the current Data_Hall changes, THE Rackwalk_Client SHALL report to the Rackwalk_Backend which Data_Halls the Rackwalk_Client has open (hall-model Requirement 8, criteria 12 and 13).
9. WHEN a State_Sync update changes the Group_Entities of which a Hall_Item is a member, THE Fallback_View SHALL update the members listed under the entry of each affected Group_Entity (Requirement 3, criterion 20) and the Group_Entities listed in the details of each affected Component (Requirement 7, criterion 10) at that State_Sync update without reloading the hierarchy.

### Requirement 6: Fallback View Performance

**User Story:** As an Operator, I want the Fallback_View to load and update as fast as the Hall_View on an ordinary laptop, so that the Fallback_View is practical during day-to-day work.

#### Acceptance Criteria

1. WHEN a User opens a Data_Hall within the scale target in the Fallback_View on Reference_Hardware over a 50 Mbps connection, THE Fallback_View SHALL show the entries of that Data_Hall's Rows, Racks, Equipment items, and Extension entities without Equipment, each reachable by keyboard, within 15 seconds.
2. WHEN a State_Sync update changes up to 1,000 Hall_Items and Extension entities without Equipment in total, THE Fallback_View SHALL show all of the changes in the entries, listings, and details that the Fallback_View shows on Reference_Hardware within 1 second of receipt.
3. WHEN the User expands the entry of a Rack of a Data_Hall within the scale target on Reference_Hardware, THE Fallback_View SHALL show the entries of the Components of the Rack's Equipment items, with the entries of the Links listed under those Components (Requirement 3, criteria 15 and 16), each reachable by keyboard, within 1 second.
4. WHEN the User expands the entry of a Group_Entity of a Data_Hall within the scale target on Reference_Hardware, THE Fallback_View SHALL show the members listed under that entry (Requirement 3, criterion 20), each reachable by keyboard, within 1 second.

### Requirement 7: Details in the Fallback View

**User Story:** As an Operator working in the Fallback_View, I want the same details of hosts, VMs, other equipment, components, and the entities that Extensions add as the Hall_View shows, so that I can inspect them without the Hall_View.

#### Acceptance Criteria

1. THE Fallback_View SHALL offer the View_Details action on the entry of each Equipment item, each Component, and each Extension entity without Equipment.
2. WHEN the User selects View_Details on the entry of a VM_Server, THE Fallback_View SHALL show the VM's details with the same values as View_Details on that VM_Server's Front_Panel (hall-view Requirement 4, criterion 4), including the Health_State with the recorded reason.
3. WHEN the User selects View_Details on the entry of a Host_Server, THE Fallback_View SHALL show the Host's details with the same values as View_Details on that Host_Server's Front_Panel (hall-view Requirement 4, criterion 5), including the Health_State with the recorded reason.
4. WHERE the Cloud_Adapter reports Host CPU and memory utilization, THE Fallback_View SHALL show the Host's CPU and memory utilization in the Host's details (hall-view Requirement 4, criterion 6).
5. WHERE the Cloud_Adapter's Capability_Set includes Host maintenance, WHEN the User selects View_Details on the entry of a Host_Server, THE Fallback_View SHALL show the Host's Maintenance_Mode status in the Host's details (hall-view Requirement 4, criterion 10).
6. WHEN the User closes the details of an Equipment item, a Component, or an Extension entity without Equipment, or presses Escape while those details are open, THE Fallback_View SHALL close the details while the Selected_Item and the Selected_Group_Entity stay unchanged (hall-view Requirement 4, criterion 7).
7. WHILE the details of an Equipment item, a Component, or an Extension entity without Equipment are open, THE Fallback_View SHALL update the values shown in the details as State_Sync updates arrive (hall-view Requirement 4, criterion 8).
8. WHEN the User selects View_Details on the entry of an Equipment item that represents an Extension entity, THE Fallback_View SHALL show the Extension entity's details with the same values as View_Details on that Equipment item's Front_Panel (hall-view Requirement 4, criterion 12), including the label and value of each field that the Extension_Declaration declares for the Extension entity's kind and the Health_State with the recorded reason.
9. WHEN the User selects View_Details on the entry of a Component, THE Fallback_View SHALL show the Component's details with the same values as the details of that Component in the Hall_View (hall-view Requirement 4, criterion 15), including the Component's identifier, the label and value of each field that the Extension_Declaration declares for the Component_Kind, and the Component's Health_State with the recorded reason.
10. WHILE the Fallback_View shows the details of a Component, THE Fallback_View SHALL list in those details the name and kind of each Group_Entity of which the Component is a member (hall-view Requirement 5, criterion 30).
11. WHEN the User selects View_Details on the entry of an Extension entity without Equipment, THE Fallback_View SHALL show the Extension entity's kind, identifier, name, and Health_State with the recorded reason, and the label and value of each field that the Extension_Declaration declares for the Extension entity's kind, as the Overlay_Panel of hall-view Requirement 2, criterion 9 does.
12. WHILE the Fallback_View shows the details of a Component, THE Fallback_View SHALL show in those details the Extension Operations available for the Component (vm-operations Requirement 2, criteria 3 and 6).

### Requirement 8: Operation Progress in the Fallback View

**User Story:** As an Operator who runs Operations in the Fallback_View, I want the same Operation progress as on the Front_Panel, so that I know whether my action is running, done, or failed.

#### Acceptance Criteria

1. WHEN the Operation_Service accepts an Operation on a VM or an Extension Operation, THE Fallback_View SHALL show to the submitting User, within 500 milliseconds of acceptance, the Pending Power_State for the VM or, for an Extension Operation, the pending value that the Extension_Declaration declares for the Extension Operation as the target's state on the entry of the target and in the target's details (Requirement 7), as the Hall_View does on the Power_Indicator or the panel of the target and in the target's details (vm-operations Requirement 5, criterion 1).
2. WHILE an Operation on a target is Submitted or In_Progress, THE Fallback_View SHALL show the Operation name and the elapsed time in the target's details (Requirement 7) and, for a target that is a Component, also on the entry of the Component, to every User whose Fallback_View shows the target's Data_Hall (vm-operations Requirement 5, criterion 2).
3. WHEN an Operation_Status becomes Failed, THE Fallback_View SHALL show the target's latest state reported by the Cloud_Adapter on the entry of the target and in the target's details (vm-operations Requirement 5, criterion 8).
4. WHILE an Operation on a VM or an Extension Operation is Submitted or In_Progress, THE Fallback_View SHALL show the Pending Power_State or the pending value that the State_Sync reports for the target (vm-operations Requirement 5, criterion 15) wherever the Fallback_View shows the VM's Power_State or the target's state, taking precedence over criterion 3.

### Requirement 9: Critical Notifications in the Fallback View

**User Story:** As an Operator working in the Fallback_View, I want the same Critical notifications as in the Hall_View, so that I learn of new Critical hosts, VMs, and other equipment without the Hall_View.

#### Acceptance Criteria

1. WHILE the Fallback_View is shown, THE Notification_Center SHALL show the Critical notifications of hall-view Requirement 3, criteria 12 and 13, with the same content and grouping as while the Hall_View is shown.

### Requirement 10: Health Summary in the Fallback View

**User Story:** As an Operator working in the Fallback_View, I want the Health_Summary counts for the current Data_Hall, so that I can read the health of a hall at a glance.

#### Acceptance Criteria

1. WHILE the Fallback_View has a current Data_Hall, THE Fallback_View SHALL show the Health_Summary with the count of Equipment items of each Equipment_Kind in each Health_State for the current Data_Hall (hall-view Requirement 3, criterion 7).
2. WHEN a State_Sync update changes the Health_State of an Equipment item or a Link of the current Data_Hall, or adds or removes an Equipment item or a Link of the current Data_Hall, THE Fallback_View SHALL update the Health_Summary counts at that State_Sync update.
3. WHILE the Fallback_View has a current Data_Hall and a View_Layer is on, THE Fallback_View SHALL show in the Health_Summary, for each Link_Kind that the View_Layer's Extension declares, the count of the current Data_Hall's Links of that Link_Kind in each Health_State (hall-view Requirement 3, criterion 16).

### Requirement 11: Search in the Fallback View

**User Story:** As an Operator working in the Fallback_View, I want to find a host, a VM, an entity that an Extension adds, or a component by name, identifier, or declared search field, so that I can reach the resource without moving through the hierarchy entry by entry.

#### Acceptance Criteria

1. THE Fallback_View SHALL offer a search field and show the results that the Search_Service returns for the entered search term (hall-view Requirement 2, criterion 6), with each result labeled with the result's kind (Host, VM, the kind of the Extension entity, or the Component_Kind) and each Component result labeled with the name of the entity that the Component belongs to.
2. WHEN the User selects a search result in the Fallback_View, THE Fallback_View SHALL move keyboard focus to the entry of the result in the hierarchy: the entry of the Equipment item of an entity that has Equipment, the entry of a Component (Requirement 3, criterion 21), or the entry of an Extension entity without Equipment.
3. WHEN the User selects, in the Fallback_View, a search result for an entity that has Equipment, for a Component, or for a Group_Entity, THE Fallback_View SHALL make the result's Equipment item or Component the Selected_Item as Requirement 1, criterion 1 does, or make the Group_Entity the Selected_Group_Entity as Requirement 1, criterion 14 does.
4. WHEN the User selects, in the Fallback_View, a search result for an Extension entity that has no Equipment and is not a Group_Entity, THE Fallback_View SHALL keep the Selected_Item and the Selected_Group_Entity unchanged.

### Requirement 12: Next Issue in the Fallback View

**User Story:** As an Operator working in the Fallback_View, I want to jump to the next Critical or Degraded host, VM, or other equipment, so that I can work through problems in order of severity.

#### Acceptance Criteria

1. THE Fallback_View SHALL offer the Next_Issue_Control.
2. WHEN the User activates the Next_Issue_Control in the Fallback_View, THE Fallback_View SHALL move keyboard focus, in place of the camera move of hall-view Requirement 2, criterion 8, to the entry of the next Equipment item, of any Equipment_Kind, in the current Data_Hall whose Health_State is Critical or Degraded, ordered by Severity_Order and then by Row, Rack, and Rack_Slot position, while the Selected_Item and the Selected_Group_Entity stay unchanged.

### Requirement 13: View Layers in the Fallback View

**User Story:** As an Operator working in the Fallback_View, I want to turn the visuals of each Extension on or off, as in the Hall_View, so that the hierarchy lists only the links and relationships I need while all equipment and components stay listed.

#### Acceptance Criteria

1. THE Fallback_View SHALL offer the View_Layer_Control, listing the name of the View_Layer of each enabled Extension that declares a View_Layer and whether that View_Layer is on or off (hall-view Requirement 10, criterion 12).
2. WHILE a View_Layer is off, THE Fallback_View SHALL omit from the hierarchy every entry of a Link of the Link_Kinds that the View_Layer's Extension declares.
3. WHILE a View_Layer is off, THE Fallback_View SHALL omit from the hierarchy every relationship of the Association_Kinds that the View_Layer's Extension declares, including the members listed under each Group_Entity through such an Association_Kind (Requirement 3, criteria 18 and 20).
4. WHILE a View_Layer is off, THE Fallback_View SHALL list the Components of the Component_Kinds that the View_Layer's Extension declares under the entries of their Equipment items (Requirement 3, criterion 15), as the Hall_View keeps showing them on the Front_Panels and Rear_Panels in Interactive_Mode and in the details (hall-view Requirement 4, criterion 20).
5. WHILE a View_Layer is off, THE Fallback_View SHALL show the entry of every Equipment item and of every Extension entity without Equipment, including those of the kinds that the View_Layer's Extension declares, with Health_States that include the Health_States of the Components that count toward each Equipment item (hall-view Requirement 4, criterion 21).
6. THE Fallback_View SHALL list, for every Inventory and every setting of the View_Layers, with every Rack entry expanded, the same Components under the entries of each Equipment item as with every View_Layer on (metamorphic property).
7. THE Fallback_View SHALL list, for every Inventory and every setting of the View_Layers, with every Rack entry expanded, an entry of a Link exactly when the Link's Link_Kind is declared by the Extension of a View_Layer that is on (model-based property).
