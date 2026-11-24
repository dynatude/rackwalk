# Rackwalk Product Context

This file holds the product context that every Rackwalk spec shares: the product overview, the spec map, the Extension model, the assumptions, the choices to confirm, the scope exclusions, and the glossary. Each spec defines its own requirements and only the terms that are new to that spec.

## Product Overview

Rackwalk is a web application that presents a cloud environment as a walkable 3D data hall. Each cloud region becomes a hall, and each availability zone becomes one or more rows of racks. Physical hosts appear as servers mounted in host racks. Each virtual machine (VM) also appears as its own server mounted in a VM rack. VM racks sit in the rows of the VM's availability zone, and VM servers carry a visual cue that sets them apart from host servers. Selecting a host highlights the VMs it runs, and selecting a VM highlights its host.

Users walk the aisles in a first-person view, read health at a glance from status lights and summaries, run lifecycle operations (power on, power off, reboot, suspend, resume, view details) from each VM server's front panel, and run maintenance operations from each host server's front panel. Rackwalk asks for confirmation before disruptive operations, reports operation progress and results, keeps displayed state current through periodic refresh and change events, enforces role-based access, and records every operation in an audit log. An accessible 2D fallback view offers the same information, hosting relationships, and operations for browsers or users that cannot use the 3D view.

Hosts and switches show their network ports on the rear of the racks with cables running through overhead trays, VMs show their virtual interfaces, and selecting a port, cable, switch, or network highlights what it connects to; Operators can connect and disconnect VM interfaces. Rackwalk's core is built for Extensions, and networking is the first.

## Spec Map

Rackwalk is specified as seven specs, each in `.kiro/specs/<spec-name>/`. Build them in the order below. Each spec builds on the specs in its "Builds on" column.

| Order | Spec | Scope | Builds on |
|---|---|---|---|
| 1 | hall-model | Cloud_Adapter interface, Simulated_Adapter, inventory retrieval, automatic layout mapping, health model, the backend side of live updates, and the Extension model: Extension_Declarations, Equipment_Kinds, Rack_Kinds, Components, Links, and Association_Kinds. | None |
| 2 | hall-view | 3D rendering, navigation and search, at-a-glance health visuals, read-only Front_Panels, selection and Hosting_Association highlighting, the client side of live updates, keyboard and screen reader support in the Hall_View, and drawing of Extension Equipment, Rear_Panels, Components, Links, and View_Layers. | hall-model |
| 3 | access-and-audit | Sign-in, Roles and the Permission_Matrix, and the Audit_Log. | hall-model, hall-view (sign-in screens and audit log screens live in the client) |
| 4 | vm-operations | VM and Host Operations, Operations declared by Extensions, confirmation, progress and results, Operation error handling, and Front_Panel and Rear_Panel operation controls. | hall-view, access-and-audit |
| 5 | administration | Cloud_Connection management, the first production Cloud_Adapter, Layout_Definition file import and export, Topology_Definition files, and Extension Equipment in Layout_Definitions. | hall-view, access-and-audit (Administrator-only access and audited changes) |
| 6 | fallback-view | The 2D Fallback_View and Fallback_View entries for every Hall_Item. | hall-view, vm-operations |
| 7 | network-topology | The Network_Extension, the first Extension: Network_Ports, Virtual_Interfaces, Networks, Switches, Network_Racks, Network_Cables, network health, the Network_Layer, network selection highlights, and the Connect_Interface and Disconnect_Interface Operations. | hall-model, hall-view, vm-operations, administration (Topology_Definition files); its 2D presentation comes from fallback-view's generic Extension entries |

The administration spec can be built before vm-operations if real cloud data is wanted sooner, but not before access-and-audit.

The visual parts of the network-topology spec can be built right after hall-view, on the Simulated_Adapter. Its Operations take effect once vm-operations is built, and its Topology_Definition support once administration is built.

## Extension Model

Specs 1 to 6 in the Spec Map are the core specs. The core specs define generic extension points, and an Extension adds kinds only through its Extension_Declaration. Core criteria apply to every kind that an Extension declares. For example, a core criterion about Equipment also applies to Switch_Equipment, and a core criterion about Disruptive_Operations also applies to Disconnect_Interface. A future addition, such as storage or power cabling, becomes a new Extension spec and needs no change to core criteria.

The extension points are:

- **Entity and Component kinds.** An Extension declares kinds of Inventory entities, the Equipment_Kinds that represent them, and Component_Kinds with their Panel_Faces, together with the fields and Health_Signals of each kind and the Capability_Set features through which Cloud_Adapters report them.
- **Rack_Kinds and placement.** An Extension declares Rack_Kinds with the Equipment_Kinds that each Rack_Kind holds, and declares where the Layout_Mapper places Equipment that belongs to no single Availability_Zone.
- **Links.** An Extension declares Link_Kinds with the Component_Kinds that each Link_Kind connects, and the Hall_Renderer routes every Link through the Cable_Trays.
- **Association_Kinds.** An Extension declares Association_Kinds, and the Rackwalk_Client highlights and lists the Associated_Items of each Association_Kind in the same way as for the Hosting_Association.
- **Health.** An Extension declares default Health_Rules for its kinds and whether each Component_Kind counts toward the Health_State of its Equipment, and the Health_Aggregator applies these declarations.
- **Hall data and State_Sync.** The Rackwalk_Backend includes Extension entities, Components, and Links in the Layout and state of each Data_Hall, and State_Sync keeps them current in every connected Rackwalk_Client.
- **Simulated_Adapter data.** The Simulated_Adapter generates entities, Components, and Links of the kinds that each enabled Extension declares, so that every Extension can be built and demonstrated without a real cloud.
- **Drawing and View_Layers.** The Hall_Renderer draws Extension Equipment, Components, and Links as their kinds declare, and the Components, Links, and Association_Highlights of each Extension form one View_Layer that the User turns on or off.
- **Rear_Panels.** The Rackwalk_Client shows each Component whose Panel_Face is rear on the Rear_Panel of its Equipment, with the Component's states and the Operations available for the Component.
- **The Fallback_View.** The Fallback_View presents every Hall_Item, including Extension Equipment, Components, and Links, through generic entries, so that an Extension needs no 2D presentation of its own.
- **Operations.** An Extension declares Operations with their targets and validity tables and states which of them are Disruptive_Operations, and the core criteria for Operations, such as confirmation, progress, permissions, and auditing, apply to them.
- **Layout_Definition and Topology_Definition files.** Layout_Definitions can place Extension Equipment, and each Extension declares the Topology_Definition entries through which Administrators add the entities, Components, and Links that a provider does not report.

## Assumptions

The original request left several points open. This document assumes the following. Each assumption can be revised during review.

1. **Provider-agnostic backend.** Rackwalk talks to clouds only through a Cloud_Adapter interface. The first release ships a Simulated_Adapter (for demos, development, and testing) and at least one production Cloud_Adapter. The production provider is not yet chosen. A private cloud platform that exposes physical hosts (for example VMware vSphere or OpenStack) fits the hall metaphor best, because Rackwalk can then show both Host_Racks and VM_Racks and the Hosting_Association between them.
2. **Clouds without host visibility.** Where a provider does not expose physical hosts (for example AWS EC2 or Azure Virtual Machines), the Data_Halls of that Cloud_Connection contain VM_Racks only, and Rackwalk shows no Hosting_Association for those VMs.
3. **Synthesized layout.** Rack and row positions are generated from the inventory. Host_Server positions represent real physical locations only when an Administrator supplies a Layout_Definition file. VM_Server positions are logical. A Layout_Definition can arrange VM_Servers, but a VM_Server's Rack_Slot does not represent a physical location.
4. **Backend holds credentials.** The Rackwalk_Backend holds cloud credentials and performs all cloud API calls. The browser never calls cloud APIs directly.
5. **Supported clients.** Current desktop versions of Chrome, Edge, Firefox, and Safari, used with keyboard and mouse. The Hall_View requires WebGL 2.
6. **Identity.** Users sign in through an existing OpenID Connect identity provider. Rackwalk maps identity provider groups to Rackwalk Roles.
7. **Scale target.** One Data_Hall holds up to 2,000 Hosts and 20,000 VMs, which is up to 22,000 Servers. At the default rack capacities this is about 100 Host_Racks and 500 VM_Racks. The network scale per Data_Hall is up to 500 Switches, 50,000 Network_Ports, 80,000 Virtual_Interfaces, 25,000 Network_Cables, and 4,000 Networks, and up to 500,000 Network memberships. Up to 50 Users are connected at the same time.
8. **VM placement (user decision).** Each VM occupies its own Rack_Slot in a VM_Rack. The VM_Racks of an Availability_Zone sit in the Rows of that Availability_Zone, alongside its Host_Racks. A Rack holds only Host_Servers or only VM_Servers. A VM_Server keeps its Rack_Slot when the VM migrates to another Host. Only the Hosting_Association shown on selection changes.
9. **Network data sources.** Cloud_Adapters report Network_Ports, Virtual_Interfaces, and Networks where their Capability_Set includes network interfaces, and Switches and Network_Cables where the provider reports neighbor data such as LLDP or CDP (for example VMware vSphere). Where a provider reports no cabling, Administrators can supply a Topology_Definition. The Simulated_Adapter generates all network data. Clouds without host visibility show Virtual_Interfaces and Networks only.
10. **Rear ports (user decision).** Ports and cables are on the rear face of the Racks. Users walk the rear aisle and use the Rear_Panel of each Equipment item to work with ports and cables. Every Row has a walkable aisle at its front and at its rear.
11. **Interface operations (user decision).** Rackwalk offers the Connect_Interface and Disconnect_Interface Operations on a VM's Virtual_Interfaces.
12. **Pluggability (user decision).** The core specs define generic extension points, and the network feature is the first Extension, specified in the network-topology spec. Future additions, such as storage or power cabling, become new Extension specs that need no change to core criteria. The Extension Model section lists the extension points.

## Choices to Confirm

The following choices were made without user input while revising the VM placement model (items 1 to 7) and adding the Extension model and the Network_Extension (items 8 and 9). Each one can be changed during review.

1. **Host health excludes VM health.** A Host_Server's Health_State comes from the Host's own Health_Signals only. A faulty VM shows on its own VM_Server and leaves its Host's Status_LED unchanged. Counting the VM in both places would report one fault in two Racks and could send Operators to healthy hardware. The Host's details show the count of the Host's VMs in each Health_State instead.
2. **Availability_Zone change moves the Server.** Each Row holds one Availability_Zone, so a Host or VM whose Availability_Zone changes moves to a Rack in a Row of the new Availability_Zone. Migration between Hosts within one Availability_Zone keeps the VM_Server's Rack_Slot.
3. **Rack capacities.** Host_Racks keep the previous default of 20 Rack_Slots (2U servers in a 42U rack). VM_Racks default to 40 Rack_Slots (1U servers in a 42U rack). Both are configurable from 1 to 48. A new Racks_Per_Row limit (default 20, configurable from 1 to 50) keeps a Data_Hall of about 600 Racks to about 30 walkable Rows.
4. **Selection model.** One Hall_Item is the Selected_Item at a time. The selection and the Association_Highlight stay in place while the User walks away, so that the User can walk to the highlighted Hall_Items. An on-screen Association_Panel lists the Associated_Items, each with a Go_To_Control.
5. **Performance targets.** The Server count per Data_Hall rises from 2,000 to 22,000. The frame-rate target stays at 30 frames per second. The time to a navigable Hall_View rises from 10 to 15 seconds. The Rackwalk_Backend response time for a Data_Hall's Layout and state rises from 2 to 3 seconds.
6. **Grouped Critical notifications.** Each VM now has its own Server, so one provider incident can turn hundreds of Servers Critical at once. When more than 10 Servers turn Critical in one State_Sync update, the Notification_Center shows one grouped notification.
7. **Simulated migrations.** The Simulated_Adapter can move VMs between Hosts at a configured rate, so that migration behavior can be demonstrated and tested.
8. **Network scale and drawing.** The hall-view frame-rate target of 30 frames per second also applies with every View_Layer on, at the network scale in Assumption 7. The Hall_Renderer draws Components only within a set distance of the camera, because one Data_Hall can hold up to 130,000 Components. The Hall_Renderer always draws the Links of a View_Layer while that View_Layer is on, at any distance from the camera.
9. **Component health counts toward Equipment.** By default, an Equipment item's Health_State is the most severe, by Severity_Order, of the Health_States of the entity that the Equipment item represents and of the Equipment item's Components. Each Extension_Declaration states for each of its Component_Kinds whether the Component_Kind counts toward the Health_State of the Equipment. This amends item 1: a Host_Server's Health_State comes from the Host's own Health_Signals and the Host_Server's counted Components, and still excludes the Health_States of the Host's VMs. Links do not count toward the Health_State of any Equipment item or Rack, and each Link shows its Health_State on the Link itself.

## Out of Scope

- Creating, deleting, resizing, or migrating VMs.
- Network configuration other than connecting and disconnecting VM Virtual_Interfaces, including switch, port, VLAN, and IP address configuration; storage and security group configuration.
- Remote console access to VMs.
- Bulk operations across multiple VMs or Servers in one request, including the VMs highlighted for a selected Host.
- VR headsets, mobile devices, and touch-first navigation.
- Showing other Users' presence inside the hall.

## Glossary

- **Rackwalk**: The complete web application, consisting of the Rackwalk_Client and the Rackwalk_Backend.
- **Rackwalk_Client**: The browser application that Users interact with.
- **Rackwalk_Backend**: The server-side service that holds credentials, calls cloud APIs, and serves the Rackwalk_Client.
- **Rackwalk_Settings**: The per-User settings of the Rackwalk_Client, including the walking speed, the reduced-motion preference, the Focus_Switch_Key, the Component_Draw_Distance, and whether each View_Layer is on.
- **User**: An authenticated person using Rackwalk. Each User holds one Role in each Data_Hall that the User is permitted to view.
- **Role**: A permission level: Viewer, Operator, or Administrator. The Backend_Configuration maps Identity_Provider groups to Roles, and Region scoping limits the Data_Halls in which a group's Role applies, so one User can hold different Roles in different Data_Halls. The access-and-audit spec defines how the Auth_Service assigns Roles.
- **Viewer**: A Role permitted to view Data_Halls, health, and details, without running Operations.
- **Operator**: A Role with all Viewer permissions plus permission to run Operations.
- **Administrator**: A Role with all Operator permissions plus permission to manage Cloud_Connections and Layout_Definitions and to query and export the Audit_Log.
- **Permission_Matrix**: The mapping from each Role to the actions that Role may perform, defined in the access-and-audit spec.
- **Identity_Provider**: The external OpenID Connect service that authenticates Users.
- **Auth_Service**: The Rackwalk_Backend component that authenticates Users, manages Sessions, and makes authorization decisions.
- **Session**: An authenticated period of use by one User.
- **Session_Idle_Timeout**: The period without User activity after which the Auth_Service ends a Session. Configurable from 5 to 480 minutes. Default 30 minutes.
- **Cloud_Connection**: A configured link from Rackwalk to one cloud account or endpoint, consisting of an identifier, a name, an adapter type, adapter settings (such as the Simulated_Adapter settings), an endpoint, and credentials.
- **Cloud_Connection_Status**: The refresh and availability status of one Cloud_Connection that the Rackwalk_Backend sends to Rackwalk_Clients. The hall-model spec defines the contents.
- **Backend_Configuration**: The settings that the Rackwalk_Backend reads at startup, including the Cloud_Connection definitions and their Simulated_Adapter settings. The format and location are chosen in design.
- **Secret_Reference**: A Backend_Configuration value that names the environment variable or the secret store entry holding a credential, in place of the credential itself.
- **Cloud_Adapter**: The Rackwalk_Backend component that translates between Rackwalk and one cloud provider's API for a Cloud_Connection.
- **Simulated_Adapter**: A Cloud_Adapter that generates a synthetic Inventory and simulates Operations without contacting a real cloud.
- **Migration_Rate**: A Simulated_Adapter setting: the number of VM migrations per minute that the Simulated_Adapter makes in one Cloud_Connection. Configurable from 0 to 1,000.
- **Fault_Rate**: A Simulated_Adapter setting: the number of faults per minute that the Simulated_Adapter creates on the Hosts, VMs, Extension entities, Components, and Links of one Cloud_Connection. Configurable from 0 to 1,000.
- **Fault_Duration**: A Simulated_Adapter setting: the time that each simulated fault lasts before the Simulated_Adapter ends the fault. Configurable from 1 to 86,400 seconds.
- **Read_Failure_Percentage**: A Simulated_Adapter setting: the percentage of read requests that the Simulated_Adapter answers with a simulated provider error. Configurable from 0 to 100.
- **Rate_Limit_Rate**: A Simulated_Adapter setting: the number of read requests per minute that the Simulated_Adapter answers with a simulated rate-limit response. Configurable from 0 to 60.
- **Authentication_Failure_Period**: A Simulated_Adapter setting: a period during which the Simulated_Adapter simulates failed authentication for one Cloud_Connection, given by a start and a length. The start counts from the time the Inventory_Service loads or saves the Cloud_Connection and is configurable from 0 to 86,400 seconds. The length is configurable from 1 to 86,400 seconds.
- **Operation_Delay**: A Simulated_Adapter setting: the time that the Simulated_Adapter waits before completing each simulated Operation. Configurable from 0 to 600 seconds.
- **Operation_Failure_Percentage**: A Simulated_Adapter setting: the percentage of simulated Operations that the Simulated_Adapter completes as failures. Configurable from 0 to 100.
- **Production_Adapter**: The first production Cloud_Adapter: a Cloud_Adapter that connects Rackwalk to the API of a real cloud provider. The provider is not yet chosen.
- **Capability_Set**: The set of Operations and event features that a Cloud_Adapter supports, including the features that Extensions declare.
- **Extension**: A part of Rackwalk that adds kinds of Inventory entities, Components, Links, Association_Kinds, Health_Rules, visuals, and Operations through an Extension_Declaration, without changes to core criteria. Extensions are enabled in the Backend_Configuration. The network-topology spec defines the first Extension, the Network_Extension.
- **Extension_Declaration**: The declaration through which an Extension adds kinds of Inventory entities, Equipment_Kinds, Rack_Kinds, Component_Kinds, Link_Kinds, Association_Kinds, the fields and Health_Signals of each kind, the fields marked for display and the search fields, appearance identifiers for the Equipment_Kinds, Component_Kinds, and Link_Kinds and an Overview_Map appearance identifier for each Rack_Kind, default Health_Rules, Capability_Set features, a View_Layer, Operations with validity tables, and the Topology_Definition entries that the Extension accepts.
- **Inventory_Service**: The Rackwalk_Backend component that manages Cloud_Connections and collects Inventory from all Cloud_Adapters.
- **Inventory**: The set of Regions, Availability_Zones, Hosts, VMs, Hosting_Associations, Extension entities, Components, and Links retrieved from one Cloud_Connection. The Inventory also includes the Extension entities, Components, and Links that Topology_Definitions add to the Cloud_Connection.
- **Region**: A cloud provider's geographic or logical grouping of Availability_Zones.
- **Availability_Zone**: An isolated location within a Region.
- **Host**: A physical or hypervisor machine, reported by a Cloud_Adapter, that runs VMs.
- **VM**: A virtual machine instance reported by a Cloud_Adapter.
- **Hosting_Association**: The relationship between a VM and the Host that runs the VM, as last reported by the Cloud_Adapter. Each VM has at most one Hosting_Association at a time. VMs of providers that do not expose Hosts have no Hosting_Association. The Hosting_Association is the built-in Association_Kind.
- **Maintenance_Mode**: A Host state in which the provider stops placing new VMs on the Host. Reported by Cloud_Adapters whose Capability_Set includes Host maintenance.
- **Health_Signal**: A raw status value reported by a Cloud_Adapter for a Host, VM, Extension entity, Component, or Link, such as a status check result or a hardware alarm.
- **Power_State**: The power condition of a VM: Running, Stopped, Suspended, Pending, or Unknown. Pending means a power transition is in progress, either reported by the provider or caused by an Operation on the VM whose Operation_Status is Submitted or In_Progress.
- **Layout_Mapper**: The component that assigns Inventory entities to positions in Data_Halls.
- **Layout**: The output of the Layout_Mapper: the set of Data_Halls, Rows, and Racks with each Rack's Rack_Kind, the Rack_Slots of every Equipment item, and the Components and Links of each Data_Hall.
- **Previous_Layout**: The most recent Layout of a Data_Hall that the Rackwalk_Backend has stored. The Previous_Layout is empty when no stored Layout of the Data_Hall exists.
- **Data_Hall**: The 3D room representing one Region of one Cloud_Connection.
- **Row**: A line of Racks within a Data_Hall holding Hosts and VMs of one Availability_Zone only. A Row may contain both Host_Racks and VM_Racks. A Row may also hold Racks of Rack_Kinds that Extensions declare. The Extension that declares an Equipment_Kind also declares where Equipment of that Equipment_Kind is placed when the Equipment belongs to no single Availability_Zone.
- **Rack**: A cabinet within a Row containing numbered Rack_Slots. Each Rack has one Rack_Kind: Host_Rack, VM_Rack, or a Rack_Kind that an Extension declares.
- **Rack_Kind**: A kind of Rack, with the number of Rack_Slots in each Rack of the kind and the Equipment_Kinds that those Rack_Slots may hold. Host_Rack and VM_Rack are the built-in Rack_Kinds. Extensions declare other Rack_Kinds, such as Network_Rack.
- **Host_Rack**: A Rack whose Rack_Slots hold Host_Servers only. Each Host_Rack has Host_Slots_Per_Rack Rack_Slots. Host_Rack is a built-in Rack_Kind.
- **VM_Rack**: A Rack whose Rack_Slots hold VM_Servers only. Each VM_Rack has VM_Slots_Per_Rack Rack_Slots. VM_Rack is a built-in Rack_Kind.
- **Rack_Slot**: A numbered position within a Rack that holds at most one Equipment item. An Equipment item taller than one Rack_Slot occupies consecutive Rack_Slots.
- **Host_Slots_Per_Rack**: The number of Rack_Slots in each Host_Rack. Configurable from 1 to 48. Default 20.
- **VM_Slots_Per_Rack**: The number of Rack_Slots in each VM_Rack. Configurable from 1 to 48. Default 40.
- **Racks_Per_Row**: The maximum number of Racks in one Row. Configurable from 1 to 50. Default 20.
- **Equipment**: The visual representation of one Inventory entity mounted in one or more consecutive Rack_Slots of one Rack. Each Equipment item has one Equipment_Kind. Servers are Equipment.
- **Equipment_Kind**: A kind of Equipment, with the Rack_Kinds that may hold Equipment of the kind, the height of that Equipment in Rack_Slots, and the appearance of that Equipment. Host_Server and VM_Server are the built-in Equipment_Kinds. Extensions declare other Equipment_Kinds, such as Switch_Equipment.
- **Server**: Equipment of a built-in Equipment_Kind: the visual representation of one Host or one VM mounted in one Rack_Slot. Each Server is either a Host_Server or a VM_Server.
- **Host_Server**: A Server representing one Host.
- **VM_Server**: A Server representing one VM, drawn with the VM_Marker.
- **VM_Marker**: The visual cue on every VM_Server that distinguishes the VM_Server from Host_Servers by shape, pattern, or text, in addition to any color difference. The exact cue is chosen in design.
- **Component**: A part of one Inventory entity, such as a network port, that Rackwalk shows on the entity's Equipment. Each Component has one Component_Kind and one Health_State.
- **Component_Kind**: A kind of Component, declared by an Extension, with the Equipment_Kinds that Components of the kind belong to, the Panel_Face on which those Components appear, the fields and Health_Signals of those Components, and whether the Health_State of each such Component counts toward the Health_State of the Component's Equipment.
- **Panel_Face**: The face of Equipment on which a Component appears: front or rear.
- **Link**: A connection between two Components, such as a network cable. Each Link has one Link_Kind and one Health_State.
- **Link_Kind**: A kind of Link, declared by an Extension, with the Component_Kinds that Links of the kind connect, the fields and Health_Rules of those Links, and the route of those Links through the Cable_Trays.
- **Cable_Tray**: An overhead tray above each Row, and between Rows, through which the Hall_Renderer routes Links.
- **Hall_Item**: An Equipment item, a Component, or a Link.
- **Layout_Definition**: A JSON document, conforming to the Rackwalk layout schema, that assigns Equipment of every Equipment_Kind to specific Rows, Racks, and Rack_Slots and sets layout options such as Host_Slots_Per_Rack, VM_Slots_Per_Rack, and Racks_Per_Row.
- **Layout_Parser**: The component that reads Layout_Definition files into Layout_Definition objects.
- **Layout_Printer**: The component that writes Layout_Definition objects as Layout_Definition files.
- **Topology_Definition**: A JSON document, conforming to the Rackwalk topology schema, through which an Administrator adds the Extension entities, Components, and Links that a provider does not report, such as Switches and Network_Cables.
- **Topology_Parser**: The component that reads Topology_Definition files into Topology_Definition objects.
- **Topology_Printer**: The component that writes Topology_Definition objects as Topology_Definition files.
- **Hall_Renderer**: The Rackwalk_Client component that draws a Data_Hall in 3D, including overlays and the Overview_Map.
- **Hall_View**: The 3D first-person presentation of a Data_Hall.
- **Hall_Selector**: The on-screen list of Data_Halls, grouped by Cloud_Connection, from which the User opens a Data_Hall.
- **Overlay_Panel**: An on-screen panel shown over the Hall_View. The Overlay_Panels include the Hall_Selector, the Overview_Map, the Health_Summary, the Association_Panel, the Notification_Center, the Keyboard_Help, and the panels that hold the search field, the Next_Issue_Control, and the Clear_Selection_Control.
- **Keyboard_Help**: The on-screen panel that lists the keys of the Hall_View keyboard commands, including the Focus_Switch_Key.
- **Focus_Switch_Key**: The key that moves keyboard focus from the Hall_View to the Overlay_Panels and back. Default F6. Each User can change the key in the Rackwalk_Settings.
- **Screen_Reader_Live_Region**: A part of the page whose changed content screen readers announce without moving keyboard focus, such as a WAI-ARIA live region.
- **Reduced_Detail_Mode**: A Hall_Renderer mode that draws the Hall_View with fewer graphical details to raise the frame rate. The reductions are chosen in design and can include a shorter Component_Draw_Distance and Links drawn as simple lines.
- **Fallback_View**: A 2D presentation that works without WebGL and offers the same hierarchy, health, Hosting_Associations, and Operations as the Hall_View.
- **View_Toggle**: The on-screen control that switches the Rackwalk_Client between the Hall_View and the Fallback_View.
- **View_Layer**: The visuals that one Extension adds to the Hall_View and the Fallback_View: the Components of the Extension's Component_Kinds, the Links of the Extension's Link_Kinds, and the Association_Highlights of the Extension's Association_Kinds. The User turns each View_Layer on or off. Equipment stays shown whichever View_Layers are on.
- **View_Layer_Control**: The on-screen control, shown in an Overlay_Panel, that lists the View_Layer of each enabled Extension and through which the User turns each View_Layer on or off.
- **Navigation_Controller**: The Rackwalk_Client component that moves and orients the camera in the Hall_View.
- **Pointer_Look_Mode**: A Hall_View mode in which pointer movement rotates the camera. How the User enters and leaves Pointer_Look_Mode is chosen in design.
- **Walkable_Area**: The floor area of a Data_Hall outside Racks and walls.
- **Hall_Entrance**: The point in the Walkable_Area of a Data_Hall where the camera starts when the User opens the Data_Hall from the Hall_Selector. The exact position and heading are chosen in design.
- **Overview_Map**: A 2D top-down map of the current Data_Hall showing Rack positions, Rack_Kinds, Rack health, and the camera position and heading.
- **Search_Service**: The component that finds Hosts, VMs, Extension entities, and Components by name, by identifier, and by the search fields that Extension_Declarations name, such as MAC addresses and IP addresses.
- **Next_Issue_Control**: The on-screen control that moves the camera to face the next Critical or Degraded Equipment item, of any Equipment_Kind, in the current Data_Hall. The camera faces the Front_Panel of that Equipment item, or the Rear_Panel when a Component whose Panel_Face is rear determines the Equipment item's Health_State. In the Fallback_View, the Next_Issue_Control moves keyboard focus to the entry of the next Critical or Degraded Equipment item, of any Equipment_Kind, in the current Data_Hall.
- **Interaction_Distance**: The maximum distance between the camera and the Front_Panel or Rear_Panel of an Equipment item at which a User can open that Front_Panel or Rear_Panel by pointer selection. Default 3 meters at real-world scale.
- **Component_Draw_Distance**: The maximum distance between the camera and a Component at which the Hall_Renderer draws the Component in the Hall_View. Each User can change the Component_Draw_Distance in the Rackwalk_Settings. Default 10 meters at real-world scale. While the Reduced_Detail_Mode is active, the Reduced_Detail_Mode can shorten the Component_Draw_Distance without changing the Rackwalk_Settings.
- **Selected_Item**: The one Hall_Item that the User has selected by pointer, by keyboard, from a search result, or in the Fallback_View. At most one Hall_Item is the Selected_Item at a time. The selection remains until the User selects another Hall_Item or clears the selection. Selected_Item replaces the former term Selected_Server. Specs not yet updated say Selected_Server, which means the Selected_Item.
- **Group_Entity**: An Extension entity without Equipment, such as a Network, to which Hall_Items belong as members through an Association_Kind that an Extension_Declaration declares as membership in a group entity (hall-model Requirement 9, criterion 21). The members of a Group_Entity are the Hall_Items that the hall data carries with that Group_Entity among their group entities.
- **Selected_Group_Entity**: The one Group_Entity that the User has selected from a search result, from the details of a Component, or in the Fallback_View. While a Group_Entity is the Selected_Group_Entity, no Hall_Item is the Selected_Item, the Hall_Renderer applies the Association_Highlight to the members of the Group_Entity, and the Association_Panel lists those members. Selecting a Hall_Item or clearing the selection clears the Selected_Group_Entity.
- **Clear_Selection_Control**: The on-screen control that clears the Selected_Item and the Health_Summary highlight.
- **Association_Kind**: A kind of relationship between two Hall_Items that Rackwalk shows when either Hall_Item is the Selected_Item. The Hosting_Association is the built-in Association_Kind. Extensions declare other Association_Kinds, such as Network_Membership. Every Link also relates the two Components that the Link connects.
- **Associated_Item**: A Hall_Item related to the Selected_Item through an Association_Kind or a Link. Through the Hosting_Association, the Associated_Items of a Host_Server are the VM_Servers of the VMs that the Host runs, and the Associated_Item of a VM_Server is the Host_Server of the Host that runs the VM. Associated_Item replaces the former term Associated_Server. Specs not yet updated say Associated_Server, which means the Associated_Item.
- **Association_Highlight**: The visual marking that the Hall_Renderer applies to every Associated_Item of the Selected_Item. The Association_Highlights of different Association_Kinds are distinguishable from each other.
- **Association_Panel**: The on-screen panel that lists the Associated_Items of the Selected_Item, grouped by Association_Kind. Hall_Items related to the Selected_Item through a Link are listed under the Link's Link_Kind.
- **Go_To_Control**: The control beside each Associated_Item in the Association_Panel that moves the camera to face the Front_Panel of that Associated_Item or, when the Associated_Item is a Component whose Panel_Face is rear, the Rear_Panel of that Component's Equipment.
- **Front_Panel**: The interactive front face of Equipment. A VM_Server's Front_Panel shows the Status_LED, the Power_Indicator, VM details, and VM Operations. A Host_Server's Front_Panel shows the Status_LED, Host details, and Host Operations.
- **Rear_Panel**: The interactive rear face of Equipment. The Rear_Panel shows the Equipment's Components whose Panel_Face is rear, the states of those Components, and the Operations available for those Components.
- **Interactive_Mode**: The state of a Front_Panel or a Rear_Panel in which the User can read the information and use the actions that the Front_Panel or Rear_Panel offers, such as View_Details.
- **Power_Indicator**: The element on a VM_Server's Front_Panel that shows the VM's Power_State.
- **Status_LED**: The light that shows an Equipment item's Health_State on both the Front_Panel and the Rear_Panel of the Equipment item.
- **Rack_Beacon**: The light on top of a Rack that shows the Rack's Health_State.
- **Health_Summary**: An on-screen panel showing, for the current Data_Hall, the count of Equipment items of each Equipment_Kind in each Health_State and, while a View_Layer is on, the count of that View_Layer's Links in each Health_State.
- **Health_State**: One of Healthy, Degraded, Critical, or Unknown.
- **Severity_Order**: The ranking of Health_States from most severe to least severe: Critical, Degraded, Unknown, Healthy.
- **Health_Rule**: A configured rule that maps Health_Signals to a Health_State.
- **Health_Aggregator**: The component that computes Health_States for VMs, Hosts, Servers, Racks, Rows, and Data_Halls. The Health_Aggregator also computes Health_States for Components, Links, and every Equipment item.
- **Operation**: A User-requested change to a VM or Host: Power_On, Power_Off (graceful shutdown), Force_Power_Off, Reboot, Suspend, Resume, Enter_Maintenance, or Exit_Maintenance. Extensions can declare further Operations, such as Connect_Interface and Disconnect_Interface, and an Operation that an Extension declares may target a Component. View_Details is a read action and is not an Operation.
- **Disruptive_Operation**: An Operation that interrupts a running workload: Power_Off, Force_Power_Off, Reboot, Suspend, Enter_Maintenance, or Disconnect_Interface. Each Extension_Declaration states which of the Extension's Operations are Disruptive_Operations.
- **Operation_Validity_Table**: The two tables in the vm-operations spec that list the states from which each Operation is valid and the expected resulting state. The VM table lists, for each VM Operation, the Power_States from which the Operation is valid and the expected resulting Power_State. The Host table lists, for Enter_Maintenance and Exit_Maintenance, the Maintenance_Mode status from which the Operation is valid and the expected resulting Maintenance_Mode status. The Operation_Validity_Table also covers the validity tables in Extension_Declarations.
- **Operation_Service**: The Rackwalk_Backend component that validates, submits, and tracks Operations.
- **Operation_Status**: The status of an Operation: Submitted, In_Progress, Succeeded, Failed, or Timed_Out. Succeeded, Failed, and Timed_Out are terminal.
- **Operation_Timeout**: The maximum time an Operation may remain In_Progress before the Operation_Service marks the Operation Timed_Out. Configurable. Default 300 seconds.
- **Error_Category**: The classification of an Operation failure: Authentication, Authorization, Not_Found, Conflict, Rate_Limited, Timeout, or Provider_Error.
- **Confirmation_Dialog**: The prompt that asks the User to confirm a Disruptive_Operation before submission.
- **Notification_Center**: The Rackwalk_Client component that shows notifications and the list of the User's Operations in the current Session.
- **State_Sync**: The component that keeps displayed Inventory, Power_States, Health_States, and Hosting_Associations current in every connected Rackwalk_Client. State_Sync also keeps current the states that Extensions declare, such as Link_State and Connection_State, and the relationships of the Association_Kinds that Extensions declare, such as Network_Membership.
- **Change_Event**: A provider notification that one Host, VM, Extension entity, Component, or Link changed, carrying the key of what changed, the new values (including a VM's Hosting_Association), and a provider timestamp or sequence number.
- **Refresh_Interval**: The period between full state refreshes from a Cloud_Adapter. Configurable from 5 to 300 seconds. Default 30 seconds.
- **Staleness_Threshold**: Three times the Refresh_Interval.
- **Stale_Indicator**: A visual marker showing that displayed data is older than the Staleness_Threshold, together with the time of the last successful refresh.
- **Unavailable_Banner**: The banner, shown on each Data_Hall of a Cloud_Connection that is marked Unavailable, that names the Cloud_Connection.
- **Disconnected_Banner**: The banner that tells the User that the Rackwalk_Client has lost the connection to the Rackwalk_Backend.
- **Audit_Log**: The append-only record of security-relevant actions in Rackwalk.
- **Audit_Entry**: One record in the Audit_Log.
- **Audit_Outcome**: The outcome recorded in each Audit_Entry: Accepted or Rejected for the decision on a request, and Succeeded, Failed, or Timed_Out for the result of an action or event.
- **Audit_Retention_Period**: The period for which the Audit_Log keeps each Audit_Entry before the automatic retention process removes the Audit_Entry. Configurable from 90 to 3,650 days. Default 365 days.
- **Reference_Hardware**: A laptop with an integrated GPU of Intel Iris Xe class or better, 16 GB RAM, a 1920×1080 display, and the current version of Chrome.
- **Network_Extension**: The Extension defined in the network-topology spec.
- **Switch**: A network switch, reported by a Cloud_Adapter or defined in a Topology_Definition, shown as Switch_Equipment in a Network_Rack.
- **Switch_Equipment**: The Equipment_Kind of Switches.
- **Network_Rack**: The Rack_Kind that holds Switch_Equipment.
- **Network_Slots_Per_Rack**: The number of Rack_Slots in each Network_Rack. Configurable from 1 to 48. Default 40.
- **Network_Port**: A physical network port of a Host or a Switch, shown as a Component on the rear face of the Host_Server or the Switch_Equipment.
- **Virtual_Interface**: A virtual network interface of a VM, shown as a Component on the rear face of the VM_Server.
- **Network**: A network, such as a VLAN, port group, or subnet, that Network_Ports and Virtual_Interfaces belong to.
- **Network_Membership**: The Association_Kind that relates Components belonging to the same Network.
- **Network_Cable**: The Link_Kind that connects two Network_Ports.
- **Neighbor_Data**: The data that a Host's physical network interface receives through the Link Layer Discovery Protocol (LLDP) or the Cisco Discovery Protocol (CDP) from the device at the other end of the interface's cable, such as the device's chassis identifier, system name, system description, and management address, and the identifier and description of the device's port.
- **Link_State**: The state of a Network_Port: Up, Down, or Unknown.
- **Administrative_State**: Whether a Network_Port is meant to carry traffic: Up when the Network_Port is enabled for use, Down when the Network_Port is disabled or set aside as unused.
- **Port_Error_Threshold**: The error rate above which the default Health_Rules rate a Network_Port Degraded, as the percentage of the frames that the Network_Port sent and received in the most recent Refresh_Interval that had errors. Configurable from 0 to 100. Default 0.1.
- **Connection_State**: The state of a Virtual_Interface: Connected, Disconnected, Pending, or Unknown.
- **Connect_Interface**: An Operation, declared by the Network_Extension, that connects one Virtual_Interface of a VM.
- **Disconnect_Interface**: An Operation, declared by the Network_Extension, that disconnects one Virtual_Interface of a VM. Disconnect_Interface is a Disruptive_Operation.
- **Network_Layer**: The View_Layer of the Network_Extension.
