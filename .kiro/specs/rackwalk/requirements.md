# Requirements Document

## Introduction

Rackwalk is a web application that presents a cloud environment as a walkable 3D data hall. Each cloud region becomes a hall, and each availability zone becomes one or more rows of racks. Physical hosts appear as servers mounted in host racks. Each virtual machine (VM) also appears as its own server mounted in a VM rack. VM racks sit in the rows of the VM's availability zone, and VM servers carry a visual cue that sets them apart from host servers. Selecting a host highlights the VMs it runs, and selecting a VM highlights its host. Users walk the aisles in a first-person view, read health at a glance from status lights and summaries, run lifecycle operations (power on, power off, reboot, suspend, resume, view details) from each VM server's front panel, and run maintenance operations from each host server's front panel. Rackwalk asks for confirmation before disruptive operations, reports operation progress and results, keeps displayed state current through periodic refresh and change events, enforces role-based access, and records every operation in an audit log. An accessible 2D fallback view offers the same information, hosting relationships, and operations for browsers or users that cannot use the 3D view.

### Assumptions

The original request left several points open. This document assumes the following. Each assumption can be revised during review.

1. **Provider-agnostic backend.** Rackwalk talks to clouds only through a Cloud_Adapter interface. The first release ships a Simulated_Adapter (for demos, development, and testing) and at least one production Cloud_Adapter. The production provider is not yet chosen. A private cloud platform that exposes physical hosts (for example VMware vSphere or OpenStack) fits the hall metaphor best, because Rackwalk can then show both Host_Racks and VM_Racks and the Hosting_Association between them.
2. **Clouds without host visibility.** Where a provider does not expose physical hosts (for example AWS EC2 or Azure Virtual Machines), the Data_Halls of that Cloud_Connection contain VM_Racks only, and Rackwalk shows no Hosting_Association for those VMs.
3. **Synthesized layout.** Rack and row positions are generated from the inventory. Host_Server positions represent real physical locations only when an Administrator supplies a Layout_Definition file. VM_Server positions are logical. A Layout_Definition can arrange VM_Servers, but a VM_Server's Rack_Slot does not represent a physical location.
4. **Backend holds credentials.** The Rackwalk_Backend holds cloud credentials and performs all cloud API calls. The browser never calls cloud APIs directly.
5. **Supported clients.** Current desktop versions of Chrome, Edge, Firefox, and Safari, used with keyboard and mouse. The Hall_View requires WebGL 2.
6. **Identity.** Users sign in through an existing OpenID Connect identity provider. Rackwalk maps identity provider groups to Rackwalk Roles.
7. **Scale target.** One Data_Hall holds up to 2,000 Hosts and 20,000 VMs, which is up to 22,000 Servers. At the default rack capacities this is about 100 Host_Racks and 500 VM_Racks. Up to 50 Users are connected at the same time.
8. **VM placement (user decision).** Each VM occupies its own Rack_Slot in a VM_Rack. The VM_Racks of an Availability_Zone sit in the Rows of that Availability_Zone, alongside its Host_Racks. A Rack holds only Host_Servers or only VM_Servers. A VM_Server keeps its Rack_Slot when the VM migrates to another Host. Only the Hosting_Association shown on selection changes.

### Choices to Confirm

The following choices were made without user input while revising the VM placement model. Each one can be changed during review.

1. **Host health excludes VM health.** A Host_Server's Health_State comes from the Host's own Health_Signals only. A faulty VM shows on its own VM_Server and leaves its Host's Status_LED unchanged. Counting the VM in both places would report one fault in two Racks and could send Operators to healthy hardware. The Host's details show the count of the Host's VMs in each Health_State instead.
2. **Availability_Zone change moves the Server.** Each Row holds one Availability_Zone, so a Host or VM whose Availability_Zone changes moves to a Rack in a Row of the new Availability_Zone. Migration between Hosts within one Availability_Zone keeps the VM_Server's Rack_Slot.
3. **Rack capacities.** Host_Racks keep the previous default of 20 Rack_Slots (2U servers in a 42U rack). VM_Racks default to 40 Rack_Slots (1U servers in a 42U rack). Both are configurable from 1 to 48. A new Racks_Per_Row limit (default 20, configurable from 1 to 50) keeps a Data_Hall of about 600 Racks to about 30 walkable Rows.
4. **Selection model.** One Server is the Selected_Server at a time. The selection and the Association_Highlight stay in place while the User walks away, so that the User can walk to the highlighted Servers. An on-screen Association_Panel lists the Associated_Servers, each with a go-to control.
5. **Performance targets.** The Server count per Data_Hall rises from 2,000 to 22,000. The frame-rate target stays at 30 frames per second. The time to a navigable Hall_View rises from 10 to 15 seconds. The Rackwalk_Backend response time for a Data_Hall's Layout and state rises from 2 to 3 seconds.
6. **Grouped Critical notifications.** Each VM now has its own Server, so one provider incident can turn hundreds of Servers Critical at once. When more than 10 Servers turn Critical in one State_Sync update, the Notification_Center shows one grouped notification.
7. **Simulated migrations.** The Simulated_Adapter can move VMs between Hosts at a configured rate, so that migration behavior can be demonstrated and tested.

### Out of Scope

- Creating, deleting, resizing, or migrating VMs.
- Network, storage, and security group configuration.
- Remote console access to VMs.
- Bulk operations across multiple VMs or Servers in one request, including the VMs highlighted for a selected Host.
- VR headsets, mobile devices, and touch-first navigation.
- Showing other Users' presence inside the hall.

## Glossary

- **Rackwalk**: The complete web application, consisting of the Rackwalk_Client and the Rackwalk_Backend.
- **Rackwalk_Client**: The browser application that Users interact with.
- **Rackwalk_Backend**: The server-side service that holds credentials, calls cloud APIs, and serves the Rackwalk_Client.
- **User**: An authenticated person using Rackwalk. Each User holds exactly one Role.
- **Role**: A permission level assigned to a User: Viewer, Operator, or Administrator.
- **Viewer**: A Role permitted to view Data_Halls, health, and details, without running Operations.
- **Operator**: A Role with all Viewer permissions plus permission to run Operations.
- **Administrator**: A Role with all Operator permissions plus permission to manage Cloud_Connections, Layout_Definitions, and the Audit_Log.
- **Permission_Matrix**: The mapping from each Role to the actions that Role may perform, defined in Requirement 16.
- **Identity_Provider**: The external OpenID Connect service that authenticates Users.
- **Auth_Service**: The Rackwalk_Backend component that authenticates Users, manages Sessions, and makes authorization decisions.
- **Session**: An authenticated period of use by one User.
- **Session_Idle_Timeout**: The period without User activity after which the Auth_Service ends a Session. Default 30 minutes.
- **Cloud_Connection**: A configured link from Rackwalk to one cloud account or endpoint, consisting of an adapter type, an endpoint, and credentials.
- **Cloud_Adapter**: The Rackwalk_Backend component that translates between Rackwalk and one cloud provider's API for a Cloud_Connection.
- **Simulated_Adapter**: A Cloud_Adapter that generates a synthetic Inventory and simulates Operations without contacting a real cloud.
- **Capability_Set**: The set of Operations and event features that a Cloud_Adapter supports.
- **Inventory_Service**: The Rackwalk_Backend component that manages Cloud_Connections and collects Inventory from all Cloud_Adapters.
- **Inventory**: The set of Regions, Availability_Zones, Hosts, VMs, and Hosting_Associations retrieved from one Cloud_Connection.
- **Region**: A cloud provider's geographic or logical grouping of Availability_Zones.
- **Availability_Zone**: An isolated location within a Region.
- **Host**: A physical or hypervisor machine, reported by a Cloud_Adapter, that runs VMs.
- **VM**: A virtual machine instance reported by a Cloud_Adapter.
- **Hosting_Association**: The relationship between a VM and the Host that runs the VM, as last reported by the Cloud_Adapter. Each VM has at most one Hosting_Association at a time. VMs of providers that do not expose Hosts have no Hosting_Association.
- **Maintenance_Mode**: A Host state in which the provider stops placing new VMs on the Host. Reported by Cloud_Adapters whose Capability_Set includes Host maintenance.
- **Health_Signal**: A raw status value reported by a Cloud_Adapter for a Host or VM, such as a status check result or a hardware alarm.
- **Power_State**: The power condition of a VM: Running, Stopped, Suspended, Pending, or Unknown. Pending means a power transition is in progress, either reported by the provider or caused by an In_Progress Operation.
- **Layout_Mapper**: The component that assigns Inventory entities to positions in Data_Halls.
- **Layout**: The output of the Layout_Mapper: the set of Data_Halls, Rows, and Racks with each Rack's type, and the Rack_Slot of every Host_Server and VM_Server.
- **Data_Hall**: The 3D room representing one Region of one Cloud_Connection.
- **Row**: A line of Racks within a Data_Hall holding Hosts and VMs of one Availability_Zone only. A Row may contain both Host_Racks and VM_Racks.
- **Rack**: A cabinet within a Row containing numbered Rack_Slots. Each Rack is either a Host_Rack or a VM_Rack.
- **Host_Rack**: A Rack whose Rack_Slots hold Host_Servers only. Each Host_Rack has Host_Slots_Per_Rack Rack_Slots.
- **VM_Rack**: A Rack whose Rack_Slots hold VM_Servers only. Each VM_Rack has VM_Slots_Per_Rack Rack_Slots.
- **Rack_Slot**: A numbered position within a Rack that holds at most one Server.
- **Host_Slots_Per_Rack**: The number of Rack_Slots in each Host_Rack. Configurable from 1 to 48. Default 20.
- **VM_Slots_Per_Rack**: The number of Rack_Slots in each VM_Rack. Configurable from 1 to 48. Default 40.
- **Racks_Per_Row**: The maximum number of Racks in one Row. Configurable from 1 to 50. Default 20.
- **Server**: The visual representation of one Host or one VM mounted in one Rack_Slot. Each Server is either a Host_Server or a VM_Server.
- **Host_Server**: A Server representing one Host.
- **VM_Server**: A Server representing one VM, drawn with the VM_Marker.
- **VM_Marker**: The visual cue on every VM_Server that distinguishes the VM_Server from Host_Servers by shape, pattern, or text, in addition to any color difference. The exact cue is chosen in design.
- **Layout_Definition**: A JSON document, conforming to the Rackwalk layout schema, that assigns Hosts and VMs to specific Rows, Racks, and Rack_Slots and sets layout options such as Host_Slots_Per_Rack, VM_Slots_Per_Rack, and Racks_Per_Row.
- **Layout_Parser**: The component that reads Layout_Definition files into Layout_Definition objects.
- **Layout_Printer**: The component that writes Layout_Definition objects as Layout_Definition files.
- **Hall_Renderer**: The Rackwalk_Client component that draws a Data_Hall in 3D, including overlays and the Overview_Map.
- **Hall_View**: The 3D first-person presentation of a Data_Hall.
- **Fallback_View**: A 2D presentation that works without WebGL and offers the same hierarchy, health, Hosting_Associations, and Operations as the Hall_View.
- **Navigation_Controller**: The Rackwalk_Client component that moves and orients the camera in the Hall_View.
- **Walkable_Area**: The floor area of a Data_Hall outside Racks and walls.
- **Overview_Map**: A 2D top-down map of the current Data_Hall showing Rack positions, Rack types, Rack health, and the camera position and heading.
- **Search_Service**: The component that finds Hosts and VMs by name or identifier.
- **Interaction_Distance**: The maximum distance between the camera and a Server at which a User can open the Server's Front_Panel by pointer selection. Default 3 meters at real-world scale.
- **Selected_Server**: The one Server that the User has selected by pointer, by keyboard, from a search result, or in the Fallback_View. At most one Server is the Selected_Server at a time. The selection remains until the User selects another Server or clears the selection.
- **Associated_Server**: A Server linked to the Selected_Server through a Hosting_Association. For a Host_Server, the Associated_Servers are the VM_Servers of the VMs that the Host runs. For a VM_Server, the Associated_Server is the Host_Server of the Host that runs the VM.
- **Association_Highlight**: The visual marking that the Hall_Renderer applies to every Associated_Server of the Selected_Server.
- **Association_Panel**: The on-screen panel that lists the Associated_Servers of the Selected_Server.
- **Front_Panel**: The interactive face of a Server. A VM_Server's Front_Panel shows the Status_LED, the Power_Indicator, VM details, and VM Operations. A Host_Server's Front_Panel shows the Status_LED, Host details, and Host Operations.
- **Power_Indicator**: The element on a VM_Server's Front_Panel that shows the VM's Power_State.
- **Status_LED**: The light on a Front_Panel that shows the Server's Health_State.
- **Rack_Beacon**: The light on top of a Rack that shows the Rack's Health_State.
- **Health_Summary**: An on-screen panel showing the count of Host_Servers and the count of VM_Servers in each Health_State for the current Data_Hall.
- **Health_State**: One of Healthy, Degraded, Critical, or Unknown.
- **Severity_Order**: The ranking of Health_States from most severe to least severe: Critical, Degraded, Unknown, Healthy.
- **Health_Rule**: A configured rule that maps Health_Signals to a Health_State.
- **Health_Aggregator**: The component that computes Health_States for VMs, Hosts, Servers, Racks, Rows, and Data_Halls.
- **Operation**: A User-requested change to a VM or Host: Power_On, Power_Off (graceful shutdown), Force_Power_Off, Reboot, Suspend, Resume, Enter_Maintenance, or Exit_Maintenance. View_Details is a read action and is not an Operation.
- **Disruptive_Operation**: An Operation that interrupts a running workload: Power_Off, Force_Power_Off, Reboot, Suspend, or Enter_Maintenance.
- **Operation_Validity_Table**: The table in Requirement 11 that lists, for each VM Operation, the Power_States from which the Operation is valid and the expected resulting Power_State.
- **Operation_Service**: The Rackwalk_Backend component that validates, submits, and tracks Operations.
- **Operation_Status**: The status of an Operation: Submitted, In_Progress, Succeeded, Failed, or Timed_Out. Succeeded, Failed, and Timed_Out are terminal.
- **Operation_Timeout**: The maximum time an Operation may remain In_Progress before the Operation_Service marks the Operation Timed_Out. Configurable. Default 300 seconds.
- **Error_Category**: The classification of an Operation failure: Authentication, Authorization, Not_Found, Conflict, Rate_Limited, Timeout, or Provider_Error.
- **Confirmation_Dialog**: The prompt that asks the User to confirm a Disruptive_Operation before submission.
- **Notification_Center**: The Rackwalk_Client component that shows notifications and the list of the User's Operations in the current Session.
- **State_Sync**: The component that keeps displayed Inventory, Power_States, Health_States, and Hosting_Associations current in every connected Rackwalk_Client.
- **Change_Event**: A provider notification that one Host or VM changed, carrying the entity key, the new values (including a VM's Hosting_Association), and a provider timestamp or sequence number.
- **Refresh_Interval**: The period between full state refreshes from a Cloud_Adapter. Configurable from 5 to 300 seconds. Default 30 seconds.
- **Staleness_Threshold**: Three times the Refresh_Interval.
- **Stale_Indicator**: A visual marker showing that displayed data is older than the Staleness_Threshold, together with the time of the last successful refresh.
- **Audit_Log**: The append-only record of security-relevant actions in Rackwalk.
- **Audit_Entry**: One record in the Audit_Log.
- **Reference_Hardware**: A laptop with an integrated GPU of Intel Iris Xe class or better, 16 GB RAM, a 1920×1080 display, and the current version of Chrome.

## Requirements

### Requirement 1: Cloud Connection Management

**User Story:** As an Administrator, I want to connect Rackwalk to my cloud accounts, so that Rackwalk can show and manage the resources in those accounts.

#### Acceptance Criteria

1. WHEN an Administrator saves a Cloud_Connection, THE Inventory_Service SHALL authenticate with the cloud provider and report success or the provider error to the Administrator within 30 seconds.
2. WHEN a Cloud_Connection is saved, THE Inventory_Service SHALL record the Capability_Set of the Cloud_Connection's Cloud_Adapter.
3. THE Inventory_Service SHALL store Cloud_Connection credentials encrypted at rest in the Rackwalk_Backend.
4. THE Rackwalk_Backend SHALL exclude Cloud_Connection credentials from every response sent to the Rackwalk_Client.
5. IF a Cloud_Adapter fails to authenticate with the cloud provider after a Cloud_Connection was saved, THEN THE Inventory_Service SHALL mark the Cloud_Connection as Unavailable and show the authentication error to Administrators.
6. WHERE the Simulated_Adapter is selected for a Cloud_Connection, THE Simulated_Adapter SHALL generate an Inventory with Administrator-configured counts of Regions, Availability_Zones, Hosts, and VMs.
7. WHERE the Simulated_Adapter is selected for a Cloud_Connection, THE Simulated_Adapter SHALL complete each simulated Operation after a configured delay and fail a configured percentage of simulated Operations.
8. WHERE the Simulated_Adapter is selected and a random seed is configured, THE Simulated_Adapter SHALL generate an identical Inventory each time the same seed is used.
9. WHERE the Simulated_Adapter is selected and a migration rate is configured, THE Simulated_Adapter SHALL move VMs between Hosts of the same Availability_Zone at the configured rate.

### Requirement 2: Inventory Retrieval

**User Story:** As an Operator, I want Rackwalk to load my cloud inventory, so that every host and VM appears in the hall.

#### Acceptance Criteria

1. WHEN the Rackwalk_Backend starts or a Cloud_Connection is added, THE Inventory_Service SHALL retrieve the Inventory from the Cloud_Connection's Cloud_Adapter.
2. THE Cloud_Adapter SHALL report for each VM the identifier, name, Region, Availability_Zone, Power_State, Health_Signals, vCPU count, memory size, IP addresses, and time of the last Power_State change.
3. WHERE the provider exposes Hosts, THE Cloud_Adapter SHALL report for each VM the identifier of the Host running the VM.
4. WHERE the provider exposes Hosts, THE Cloud_Adapter SHALL report for each Host the identifier, name, Region, Availability_Zone, and Health_Signals.
5. WHERE the Cloud_Adapter's Capability_Set includes Host maintenance, THE Cloud_Adapter SHALL report the Maintenance_Mode status of each Host.
6. WHERE the provider reports Host CPU and memory utilization, THE Cloud_Adapter SHALL report the CPU and memory utilization of each Host.
7. THE Inventory_Service SHALL identify each Host and VM by a key that combines the Cloud_Connection identifier with the provider identifier and is unique across all Cloud_Connections.
8. IF Inventory retrieval fails for one Cloud_Connection, THEN THE Inventory_Service SHALL continue retrieving Inventory from the other Cloud_Connections.

### Requirement 3: Mapping Inventory to a Data Hall Layout

**User Story:** As an Operator, I want cloud regions, zones, hosts, and VMs mapped to halls, rows, racks, and rack-mounted servers, so that I can find any host or VM by walking to it.

#### Acceptance Criteria

1. THE Layout_Mapper SHALL create one Data_Hall for each Region of each Cloud_Connection.
2. THE Layout_Mapper SHALL assign the Hosts and VMs of each Availability_Zone to one or more Rows that contain Hosts and VMs of that Availability_Zone only.
3. THE Layout_Mapper SHALL place Host_Servers in Host_Racks only and VM_Servers in VM_Racks only.
4. THE Layout_Mapper SHALL place the Host_Server of each Host in exactly one Rack_Slot of a Host_Rack within a Row assigned to the Host's Availability_Zone.
5. THE Layout_Mapper SHALL place the VM_Server of each VM in exactly one Rack_Slot of a VM_Rack within a Row assigned to the VM's Availability_Zone.
6. THE Layout_Mapper SHALL place at most Host_Slots_Per_Rack Host_Servers in each Host_Rack.
7. THE Layout_Mapper SHALL place at most VM_Slots_Per_Rack VM_Servers in each VM_Rack.
8. THE Layout_Mapper SHALL place at most Racks_Per_Row Racks in each Row.
9. WHERE a Cloud_Adapter does not expose Hosts, THE Layout_Mapper SHALL create VM_Racks only in the Data_Halls of that Cloud_Connection.
10. THE Layout_Mapper SHALL produce, for every Inventory, a Layout in which every Host and every VM appears in exactly one Rack_Slot and every Rack_Slot holds at most one Server.
11. THE Layout_Mapper SHALL produce identical Layouts each time the same Inventory is mapped with the same Layout_Definition.
12. WHEN Hosts or VMs are added to or removed from an Inventory, THE Layout_Mapper SHALL keep every Host and VM present before and after the change in the Rack_Slot that the Host's or VM's Server occupied before the change.
13. WHEN the Hosting_Association of a VM changes and the VM's Availability_Zone stays the same, THE Layout_Mapper SHALL keep the VM's VM_Server in the Rack_Slot that the VM_Server occupied before the change.
14. IF the Availability_Zone of a Host or VM changes, THEN THE Layout_Mapper SHALL move the Host's or VM's Server to a Rack_Slot of a Rack of the same type within a Row assigned to the new Availability_Zone.
15. WHERE a Layout_Definition assigns a Host or VM to a Row, Rack, and Rack_Slot, THE Layout_Mapper SHALL place the Host's or VM's Server at that Row, Rack, and Rack_Slot.
16. IF a Layout_Definition references a Host or VM that is absent from the Inventory, THEN THE Layout_Mapper SHALL skip that entry and show the unmatched Host and VM identifiers to Administrators.
17. IF a Layout_Definition entry places a Host or VM in a Row that holds Hosts or VMs of another Availability_Zone, THEN THE Layout_Mapper SHALL skip that entry, place the Host or VM as if the entry were absent, and show the skipped entry to Administrators.

### Requirement 4: Layout Definition Files

**User Story:** As an Administrator, I want to import and export layout files, so that the hall matches how my team thinks about the estate and layouts can be versioned and shared.

#### Acceptance Criteria

1. WHEN an Administrator uploads a Layout_Definition file, THE Layout_Parser SHALL parse the file into a Layout_Definition object.
2. IF an uploaded file is not well-formed JSON, THEN THE Layout_Parser SHALL reject the file with an error stating the line, column, and reason.
3. IF an uploaded file violates the Rackwalk layout schema, THEN THE Layout_Parser SHALL reject the file with an error stating the field path and the violated schema rule.
4. IF a Layout_Definition assigns more than one Host or VM to the same Rack_Slot, THEN THE Layout_Parser SHALL reject the file with an error naming the Rack_Slot and the conflicting Hosts or VMs.
5. IF a Layout_Definition assigns the same Host or VM to more than one Rack_Slot, THEN THE Layout_Parser SHALL reject the file with an error naming the Host or VM and the Rack_Slots.
6. IF a Layout_Definition assigns both Hosts and VMs to the same Rack, THEN THE Layout_Parser SHALL reject the file with an error naming the Rack.
7. IF a Layout_Definition assigns a Host to a Rack_Slot number greater than the Layout_Definition's Host_Slots_Per_Rack, or a VM to a Rack_Slot number greater than the Layout_Definition's VM_Slots_Per_Rack, THEN THE Layout_Parser SHALL reject the file with an error naming the Host or VM and the invalid Rack_Slot number.
8. IF a Layout_Definition places more than the Layout_Definition's Racks_Per_Row Racks in one Row, THEN THE Layout_Parser SHALL reject the file with an error naming the Row.
9. THE Layout_Printer SHALL format Layout_Definition objects as Layout_Definition files that conform to the Rackwalk layout schema.
10. FOR ALL valid Layout_Definition objects, parsing then printing then parsing SHALL produce an equivalent Layout_Definition object (round-trip property).
11. WHEN an Administrator requests a layout export for a Data_Hall, THE Layout_Printer SHALL produce a Layout_Definition file containing the current Row, Rack, and Rack_Slot of every Host and every VM in that Data_Hall.
12. WHEN an exported Layout_Definition is applied to the same Inventory that existed at export time, THE Layout_Mapper SHALL produce a Layout identical to the Layout at export time.
13. WHEN an Administrator applies a valid Layout_Definition, THE Hall_Renderer SHALL show the updated Layout to every connected User at the next State_Sync update.

### Requirement 5: 3D Data Hall Rendering

**User Story:** As an Operator, I want to see my cloud as a 3D data hall in which hosts and VMs are rack-mounted servers, so that I can understand the estate spatially and tell hosts from VMs at a glance.

#### Acceptance Criteria

1. WHEN a User opens a Data_Hall, THE Hall_Renderer SHALL draw the Data_Hall's Rows, Racks, and Servers at the positions given by the Layout.
2. THE Hall_Renderer SHALL draw a label on the front of each Rack showing the Rack identifier and whether the Rack is a Host_Rack or a VM_Rack.
3. THE Hall_Renderer SHALL draw a sign at each end of each Row showing the Row identifier and the Availability_Zone name.
4. THE Hall_Renderer SHALL draw every VM_Server with the VM_Marker and every Host_Server without the VM_Marker.
5. THE Hall_Renderer SHALL draw the VM_Marker with a shape, pattern, or text cue that lets Users distinguish VM_Servers from Host_Servers without color perception.
6. THE Hall_Renderer SHALL show the VM_Marker of each VM_Server at every distance at which the Hall_Renderer shows that VM_Server's Status_LED.
7. THE Hall_Renderer SHALL show a hall selector listing every Data_Hall the User is permitted to view, grouped by Cloud_Connection.
8. WHEN a User selects a Data_Hall in the hall selector, THE Hall_Renderer SHALL load the selected Data_Hall and place the camera at the Data_Hall entrance.

### Requirement 6: Navigation and Search

**User Story:** As an Operator, I want to walk the hall and jump straight to a host, a VM, or a problem, so that I can reach the resource I need without searching aisle by aisle.

#### Acceptance Criteria

1. WHILE the Hall_View has keyboard focus, WHEN the User holds a movement key (W, A, S, D, or an arrow key), THE Navigation_Controller SHALL move the camera forward, left, backward, or right at the configured walking speed (default 1.5 meters per second).
2. WHILE pointer-look mode is active, WHEN the User moves the pointer, THE Navigation_Controller SHALL rotate the camera in the direction of the pointer movement.
3. THE Navigation_Controller SHALL keep the camera position within the Walkable_Area.
4. THE Hall_Renderer SHALL show the Overview_Map for the current Data_Hall with the camera position and heading.
5. WHEN the User selects a point in the Walkable_Area on the Overview_Map, THE Navigation_Controller SHALL move the camera to that point within 1 second.
6. WHEN the User enters a search term, THE Search_Service SHALL return, within 1 second, every Host and VM whose name or identifier contains the term, compared case-insensitively, with each result labeled as a Host or a VM.
7. WHEN the User selects a search result, THE Navigation_Controller SHALL open the Data_Hall containing the result's Server and move the camera to face the Front_Panel of that Server (the Host_Server for a Host result, the VM_Server for a VM result).
8. WHEN the User activates the next-issue control, THE Navigation_Controller SHALL move the camera to face the next Server (Host_Server or VM_Server) in the current Data_Hall whose Health_State is Critical or Degraded, ordered by Severity_Order and then by Row, Rack, and Rack_Slot position.

### Requirement 7: Health State Model

**User Story:** As an Operator, I want a consistent health rating for every host, VM, rack, row, and hall, so that I can trust what the lights tell me.

#### Acceptance Criteria

1. THE Health_Aggregator SHALL assign exactly one Health_State to each VM, Host, Server, Rack, Row, and Data_Hall.
2. THE Health_Aggregator SHALL derive the Health_State of each VM and each Host from that entity's Health_Signals using the configured Health_Rules.
3. THE Health_Aggregator SHALL include default Health_Rules that assign Healthy to a VM whose Power_State is Stopped and whose Health_Signals report no fault.
4. THE Health_Aggregator SHALL set each Host_Server's Health_State to the Health_State of the Server's Host.
5. THE Health_Aggregator SHALL set each VM_Server's Health_State to the Health_State of the Server's VM.
6. THE Health_Aggregator SHALL compute each Host's Health_State from the Host's own Health_Signals, independent of the Health_States of the VMs that the Host runs.
7. THE Health_Aggregator SHALL set the Health_State of each Rack, Row, and Data_Hall to the most severe Health_State, by Severity_Order, among the Servers of the Rack, the Racks of the Row, and the Rows of the Data_Hall respectively.
8. THE Health_Aggregator SHALL produce the same aggregated Health_State for a Rack, Row, or Data_Hall regardless of the order in which the child entities are processed.
9. IF no Health_Signal has been received for a Host or VM within the Staleness_Threshold, THEN THE Health_Aggregator SHALL assign Unknown to that Host or VM.
10. IF the Health_Signals of a Host or VM match no Health_Rule, THEN THE Health_Aggregator SHALL assign Unknown to that Host or VM and record the unmatched Health_Signal values for Administrators.
11. THE Health_Aggregator SHALL record, for each Degraded, Critical, or Unknown Health_State, the reason that produced the Health_State (the matching Health_Rule and Health_Signal values, or the child entity that determined the aggregated state).

### Requirement 8: At-a-Glance Health Visualization

**User Story:** As an Operator, I want status lights, colors, and summaries in the hall, so that I can read the health of the estate at a glance.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL show each Server's Health_State on the Server's Status_LED using green for Healthy, amber for Degraded, red for Critical, and grey for Unknown.
2. THE Hall_Renderer SHALL show each Rack's Health_State on the Rack's Rack_Beacon using the same colors as the Status_LED.
3. THE Hall_Renderer SHALL draw each Rack_Beacon so that every Rack_Beacon in a Row is visible from either end of that Row.
4. THE Hall_Renderer SHALL show a distinct icon shape for each Health_State beside every Status_LED and Rack_Beacon, so that Users can distinguish Health_States without color perception.
5. THE Hall_Renderer SHALL blink each Status_LED and Rack_Beacon that shows Critical at a rate of 1 blink per second.
6. THE Front_Panel of each VM_Server SHALL show the Power_Indicator with a distinct symbol for each Power_State (Running, Stopped, Suspended, Pending, Unknown).
7. THE Hall_Renderer SHALL show the Health_Summary with the count of Host_Servers and the count of VM_Servers in each Health_State for the current Data_Hall.
8. WHEN the User selects a Health_State count in the Health_Summary, THE Hall_Renderer SHALL highlight every Server of the selected type (Host_Server or VM_Server) in that Health_State in the Hall_View, and every Rack containing such a Server on the Overview_Map.
9. THE Hall_Renderer SHALL color each Rack on the Overview_Map with the color of the Rack's Health_State.
10. THE Hall_Renderer SHALL draw Host_Racks and VM_Racks on the Overview_Map with distinct shapes or patterns.
11. WHEN the User points at or focuses a Server, THE Hall_Renderer SHALL show a tooltip with the Server type (Host or VM), the entity name, the Health_State, the Power_State and Host name for VM_Servers, and the recorded reason for any Degraded, Critical, or Unknown Health_State.
12. WHEN the Health_State of a Server changes to Critical, THE Notification_Center SHALL show a notification naming the Server, the Data_Hall, the Rack, and the recorded reason.
13. IF more than 10 Servers change to Critical in one State_Sync update, THEN THE Notification_Center SHALL show one notification stating the count of those Servers and the affected Data_Halls, in place of one notification per Server.

### Requirement 9: Front Panel Interaction and Details

**User Story:** As an Operator, I want to walk up to a host server or a VM server and use its front panel, so that I can inspect and act on that host or VM.

#### Acceptance Criteria

1. WHEN the User selects a Server within Interaction_Distance, THE Front_Panel of that Server SHALL enter interactive mode.
2. WHILE a VM_Server's Front_Panel is in interactive mode, THE Front_Panel SHALL show the VM's name, Power_State, Health_State, the Operations available for the VM, and a View_Details action.
3. WHILE a Host_Server's Front_Panel is in interactive mode, THE Front_Panel SHALL show the Host's name, Health_State, Maintenance_Mode status, the count of VMs that the Host runs, the Operations available for the Host, and a View_Details action.
4. THE Front_Panel SHALL offer an Operation only when the Operation is in the Cloud_Adapter's Capability_Set, is permitted for the User's Role by the Permission_Matrix, and is valid for the target's current state (according to the Operation_Validity_Table for a VM, and according to the Maintenance_Mode rule in Requirement 11 for a Host).
5. WHEN the User selects View_Details on a VM_Server's Front_Panel, THE Front_Panel SHALL show the VM's identifier, name, Host, Availability_Zone, Row, Rack, Rack_Slot, Power_State, Health_State with recorded reason, vCPU count, memory size, IP addresses, and time of the last Power_State change.
6. WHEN the User selects View_Details on a Host_Server's Front_Panel, THE Front_Panel SHALL show the Host's identifier, name, Availability_Zone, Row, Rack, Rack_Slot, Health_State with recorded reason, Maintenance_Mode status, and the count of VMs that the Host runs in each Power_State and in each Health_State.
7. WHERE the Cloud_Adapter reports Host CPU and memory utilization, THE Front_Panel SHALL show the Host's CPU and memory utilization in the Host's details.
8. WHEN the User presses Escape or moves the camera beyond Interaction_Distance from the Server, THE Front_Panel SHALL leave interactive mode while the Server remains the Selected_Server.
9. WHILE a Front_Panel is in interactive mode, THE Front_Panel SHALL update the displayed Power_States, Health_States, Maintenance_Mode status, and VM counts as State_Sync updates arrive.

### Requirement 10: Server Selection and Hosting Association

**User Story:** As an Operator, I want selecting a host to highlight the VMs it runs, and selecting a VM to highlight its host, so that I can see which VMs run on which host even though hosts and VMs sit in separate racks.

#### Acceptance Criteria

1. WHEN the User selects a Server by pointer, by keyboard, from a search result, or in the Fallback_View, THE Hall_Renderer SHALL make that Server the Selected_Server in place of any previous Selected_Server and highlight that Server.
2. WHILE a Host_Server is the Selected_Server, THE Hall_Renderer SHALL apply the Association_Highlight to the VM_Server of every VM that the Host runs.
3. WHILE a VM_Server is the Selected_Server, THE Hall_Renderer SHALL apply the Association_Highlight to the Host_Server of the Host that runs the VM.
4. WHILE a Server is the Selected_Server, THE Hall_Renderer SHALL mark on the Overview_Map every Rack that contains an Associated_Server.
5. THE Hall_Renderer SHALL draw the Association_Highlight with a shape, pattern, or outline that Users can distinguish from the Selected_Server highlight, the Health_Summary highlight, and the Health_State colors without color perception.
6. WHEN a Server becomes the Selected_Server, THE Hall_Renderer SHALL apply the Association_Highlight to every Associated_Server within 500 milliseconds.
7. WHILE a Host_Server is the Selected_Server, THE Association_Panel SHALL list every VM that the Host runs with the VM name, Power_State, Health_State, Row, Rack, Rack_Slot, and a go-to control.
8. WHILE a VM_Server is the Selected_Server, THE Association_Panel SHALL show the name, Health_State, Row, Rack, Rack_Slot, and a go-to control for the Host that runs the VM.
9. WHEN the User activates the go-to control of an Associated_Server in the Association_Panel, THE Navigation_Controller SHALL move the camera to face the Front_Panel of that Associated_Server while the Selected_Server stays unchanged.
10. IF the Host of the Selected_Server runs no VMs, THEN THE Association_Panel SHALL state that the Host runs no VMs.
11. IF the Inventory reports no Host for the VM of the Selected_Server, THEN THE Association_Panel SHALL state that no Host is reported for the VM.
12. WHEN the State_Sync reports that a VM runs on a different Host, THE Hall_Renderer SHALL update the Association_Highlight and the Association_Panel at that State_Sync update.
13. WHEN the User activates the clear-selection control, or presses Escape while no Front_Panel is in interactive mode, THE Hall_Renderer SHALL clear the Selected_Server and remove every Association_Highlight.
14. IF the Host or VM of the Selected_Server is removed from the Inventory, THEN THE Hall_Renderer SHALL clear the Selected_Server and remove every Association_Highlight.
15. FOR ALL Inventories and Host_Servers, the set of VM_Servers with the Association_Highlight while the Host_Server is the Selected_Server SHALL equal the set of VM_Servers of the VMs that the Inventory reports as running on that Host (model-based property).
16. FOR ALL Inventories, a VM_Server SHALL have the Association_Highlight while a Host_Server is the Selected_Server exactly when that Host_Server has the Association_Highlight while the VM_Server is the Selected_Server (symmetry property).

### Requirement 11: VM Power and Lifecycle Operations

**User Story:** As an Operator, I want to power VMs on and off and run similar lifecycle operations from each VM's front panel, so that I can act on problems where I see them.

The Operation_Validity_Table defines which VM Operations are valid in each Power_State:

| Operation | Valid from Power_State | Expected resulting Power_State |
|---|---|---|
| Power_On | Stopped | Running |
| Power_Off | Running | Stopped |
| Force_Power_Off | Running, Suspended, Pending | Stopped |
| Reboot | Running | Running |
| Suspend | Running | Suspended |
| Resume | Suspended | Running |

#### Acceptance Criteria

1. WHEN an Operator requests a VM Operation that is valid for the VM's current Power_State according to the Operation_Validity_Table, THE Operation_Service SHALL submit the corresponding request to the VM's Cloud_Adapter.
2. THE Operation_Service SHALL submit Power_Off as a graceful guest operating system shutdown request.
3. THE Operation_Service SHALL submit Force_Power_Off as an immediate power-off request.
4. IF a User requests a VM Operation that is invalid for the VM's current Power_State according to the Operation_Validity_Table, THEN THE Operation_Service SHALL reject the request with an error stating the VM's current Power_State.
5. THE Operation_Service SHALL accept, for every combination of VM Operation and Power_State, exactly the combinations listed as valid in the Operation_Validity_Table.
6. THE Operation_Service SHALL validate each Operation request in the Rackwalk_Backend against the Operation_Validity_Table, the Capability_Set, and the Permission_Matrix, independently of any check made in the Rackwalk_Client.
7. IF a User requests an Operation that is absent from the Cloud_Adapter's Capability_Set, THEN THE Operation_Service SHALL reject the request with an error naming the unsupported Operation.
8. WHILE an Operation other than Power_Off is In_Progress on a VM, THE Operation_Service SHALL reject further Operation requests for that VM with an error naming the In_Progress Operation.
9. WHILE a Power_Off Operation is In_Progress on a VM, THE Operation_Service SHALL accept a Force_Power_Off request for that VM and reject every other Operation request for that VM.
10. WHEN two Users submit Operations for the same VM within the same second, THE Operation_Service SHALL accept the request received first and reject the other request with an error naming the accepted Operation and the User who submitted the accepted Operation.
11. WHERE the Cloud_Adapter's Capability_Set includes Host maintenance, THE Operation_Service SHALL accept Enter_Maintenance for a Host that is not in Maintenance_Mode and Exit_Maintenance for a Host that is in Maintenance_Mode.

### Requirement 12: Confirmation of Disruptive Operations

**User Story:** As an Operator, I want to confirm disruptive operations before they run, so that a misclick in the hall does not take down a workload.

#### Acceptance Criteria

1. WHEN a User requests a Disruptive_Operation, THE Confirmation_Dialog SHALL show the Operation name, the target VM or Host name and identifier, the Data_Hall, Row, Rack, and Rack_Slot of the target's Server, and a statement of the expected impact before submission.
2. WHEN a User requests Enter_Maintenance, THE Confirmation_Dialog SHALL show the count of VMs that the Host runs and the count of those VMs whose Power_State is Running.
3. WHEN the User confirms in the Confirmation_Dialog, THE Operation_Service SHALL submit the Operation.
4. WHEN the User cancels or dismisses the Confirmation_Dialog, THE Operation_Service SHALL discard the request without contacting the Cloud_Adapter.
5. WHEN a User requests Force_Power_Off or Enter_Maintenance, THE Confirmation_Dialog SHALL enable the confirm control only after the User types the exact name of the target VM or Host.
6. WHEN a User requests Power_On, Resume, or Exit_Maintenance, THE Operation_Service SHALL submit the Operation without showing a Confirmation_Dialog.
7. IF the target's Power_State or Maintenance_Mode status changes while the Confirmation_Dialog is open, THEN THE Confirmation_Dialog SHALL show the new state and reset the confirmation so that the User must confirm again.
8. IF a Disruptive_Operation request reaches the Rackwalk_Backend without a recorded User confirmation, THEN THE Operation_Service SHALL reject the request.

### Requirement 13: Operation Progress and Result Feedback

**User Story:** As an Operator, I want to see each operation's progress and outcome, so that I know whether my action worked.

#### Acceptance Criteria

1. WHEN the Operation_Service accepts an Operation on a VM, THE Front_Panel of the VM's VM_Server SHALL show the Pending Power_State on the Power_Indicator within 500 milliseconds of acceptance.
2. WHILE an Operation is In_Progress, THE Front_Panel of the target's Server SHALL show the Operation name and the elapsed time in the target's details.
3. THE Operation_Service SHALL change each Operation_Status only from Submitted to In_Progress or Failed, and from In_Progress to Succeeded, Failed, or Timed_Out, and SHALL keep each terminal Operation_Status unchanged.
4. WHEN the Cloud_Adapter reports that the target reached the expected resulting state of an In_Progress Operation, THE Operation_Service SHALL set the Operation_Status to Succeeded.
5. WHEN an Operation_Status becomes Succeeded, THE Notification_Center SHALL show a success notification naming the Operation and the target.
6. IF the Cloud_Adapter reports that an Operation failed, THEN THE Operation_Service SHALL set the Operation_Status to Failed.
7. WHEN an Operation_Status becomes Failed, THE Notification_Center SHALL show a failure notification naming the Operation, the target, the Error_Category, and the provider error message.
8. WHEN an Operation_Status becomes Failed, THE Front_Panel of the target's Server SHALL show the target's latest state reported by the Cloud_Adapter.
9. IF an Operation remains In_Progress longer than the Operation_Timeout, THEN THE Operation_Service SHALL set the Operation_Status to Timed_Out and request the target's current state from the Cloud_Adapter.
10. WHEN an Operation_Status becomes Timed_Out, THE Notification_Center SHALL show a timeout notification naming the Operation, the target, and the target's latest reported state.
11. THE Notification_Center SHALL list every Operation the User submitted in the current Session with the target, Operation_Status, submission time, and completion time.

### Requirement 14: Live State Updates

**User Story:** As an Operator, I want the hall to reflect the current state of my cloud, so that I act on accurate information.

#### Acceptance Criteria

1. THE State_Sync SHALL refresh the Inventory, Power_States, Health_Signals, and Hosting_Associations from each Cloud_Adapter once per Refresh_Interval.
2. WHERE a Cloud_Adapter's Capability_Set includes Change_Events, THE State_Sync SHALL apply each received Change_Event to the displayed state within 5 seconds of receipt.
3. IF a Change_Event is older than the displayed state of the Change_Event's entity, THEN THE State_Sync SHALL discard the Change_Event.
4. THE State_Sync SHALL produce the same state whether a Change_Event is applied once or more than once.
5. THE State_Sync SHALL produce, after applying a sequence of Change_Events to a state, the same state as a full refresh taken after the last Change_Event.
6. WHEN a full refresh or an applied Change_Event reports that a VM runs on a different Host, THE State_Sync SHALL update the VM's Hosting_Association.
7. WHEN refreshed state differs from displayed state, THE Hall_Renderer SHALL update the affected Servers, Power_Indicators, Status_LEDs, Rack_Beacons, Association_Highlights, and Health_Summary without reloading the Data_Hall or moving the camera.
8. WHEN a Host or VM is added to or removed from the Inventory, THE Hall_Renderer SHALL add or remove the matching Host_Server or VM_Server at the next State_Sync update.
9. IF the last successful refresh for a Cloud_Connection is older than the Staleness_Threshold, THEN THE Hall_Renderer SHALL show the Stale_Indicator on every Data_Hall of that Cloud_Connection.
10. IF the Rackwalk_Client loses the connection to the Rackwalk_Backend, THEN THE Hall_Renderer SHALL show a disconnected banner.
11. WHILE the Rackwalk_Client is disconnected from the Rackwalk_Backend, THE State_Sync SHALL attempt reconnection with exponential backoff capped at 30 seconds between attempts.
12. WHEN the Rackwalk_Client reconnects to the Rackwalk_Backend, THE State_Sync SHALL complete a full refresh before the Hall_Renderer removes the disconnected banner.

### Requirement 15: User Authentication

**User Story:** As an Administrator, I want only signed-in users to reach Rackwalk, so that cloud resources are protected from unauthorized access.

#### Acceptance Criteria

1. WHEN an unauthenticated person requests a Rackwalk page, THE Auth_Service SHALL redirect the request to the Identity_Provider sign-in.
2. WHEN an unauthenticated request reaches a Rackwalk_Backend API endpoint, THE Auth_Service SHALL reject the request with an authentication error.
3. WHEN the Identity_Provider confirms a sign-in, THE Auth_Service SHALL start a Session and assign the Role mapped from the User's Identity_Provider groups.
4. IF a signed-in person's Identity_Provider groups map to more than one Role, THEN THE Auth_Service SHALL assign the Role with the most permissions among the mapped Roles.
5. IF a signed-in person's Identity_Provider groups map to no Role, THEN THE Auth_Service SHALL deny access and show a message directing the person to contact an Administrator.
6. IF sign-in fails at the Identity_Provider, THEN THE Auth_Service SHALL deny access and show the failure reason returned by the Identity_Provider.
7. IF a Session has no User activity for the Session_Idle_Timeout, THEN THE Auth_Service SHALL end the Session and require a new sign-in.
8. WHEN a User signs out, THE Auth_Service SHALL end the Session and invalidate the Session's credentials.
9. THE Rackwalk_Backend SHALL serve all pages and API endpoints over TLS 1.2 or later.

### Requirement 16: Role-Based Authorization

**User Story:** As an Administrator, I want each user's actions limited by role, so that viewers cannot change workloads and only administrators can change configuration.

The Permission_Matrix defines the actions each Role may perform:

| Action | Viewer | Operator | Administrator |
|---|---|---|---|
| View Data_Halls, health, and details | Yes | Yes | Yes |
| Run VM Operations | No | Yes | Yes |
| Run Host Operations (Enter_Maintenance, Exit_Maintenance) | No | Yes | Yes |
| Manage Cloud_Connections | No | No | Yes |
| Upload, apply, and export Layout_Definitions | No | No | Yes |
| Query and export the Audit_Log | No | No | Yes |

#### Acceptance Criteria

1. THE Auth_Service SHALL authorize each Rackwalk_Backend request according to the Permission_Matrix entry for the requesting User's Role.
2. IF a User requests an action that the Permission_Matrix denies for the User's Role, THEN THE Auth_Service SHALL reject the request with an authorization error.
3. THE Auth_Service SHALL return, for every combination of Role and action, the decision listed in the Permission_Matrix.
4. WHERE Region scoping is configured for an Identity_Provider group, THE Auth_Service SHALL limit viewing and Operations for Users in that group to the Data_Halls of the configured Regions.

### Requirement 17: Audit Logging

**User Story:** As an Administrator, I want a tamper-resistant record of who did what and when, so that I can investigate incidents and meet compliance obligations.

#### Acceptance Criteria

1. WHEN the Operation_Service accepts or rejects an Operation request, THE Audit_Log SHALL record an Audit_Entry with the User identity, Role, UTC timestamp, Operation, target identifier, Cloud_Connection, client IP address, and the decision with reason.
2. WHEN an Operation reaches a terminal Operation_Status, THE Audit_Log SHALL record an Audit_Entry with the terminal Operation_Status and the provider message, linked to the Audit_Entry of the Operation's submission.
3. WHEN the Auth_Service rejects a request with an authorization error, THE Audit_Log SHALL record an Audit_Entry with the User identity, the requested action, and the UTC timestamp.
4. WHEN a person signs in, fails to sign in, or signs out, THE Audit_Log SHALL record an Audit_Entry with the person's identity, the event type, and the UTC timestamp.
5. WHEN an Administrator creates, changes, or deletes a Cloud_Connection or applies a Layout_Definition, THE Audit_Log SHALL record an Audit_Entry with the Administrator identity, the change type, the affected item, and the UTC timestamp.
6. THE Audit_Log SHALL reject every request to modify or delete an existing Audit_Entry.
7. THE Audit_Log SHALL retain each Audit_Entry for the configured retention period, with a default of 365 days.
8. WHEN an Administrator queries the Audit_Log by time range, User, target, Operation, or outcome, THE Audit_Log SHALL return the matching Audit_Entries in reverse chronological order within 3 seconds for an Audit_Log of up to 1,000,000 Audit_Entries.
9. WHEN an Administrator exports query results, THE Audit_Log SHALL produce an RFC 4180 CSV file containing every matching Audit_Entry with all recorded fields.
10. FOR ALL sets of Audit_Entries, parsing an exported CSV file with an RFC 4180 parser SHALL produce field values equal to the field values of the exported Audit_Entries (round-trip property).
11. IF the Audit_Log cannot record the Audit_Entry for an Operation submission, THEN THE Operation_Service SHALL reject the Operation without contacting the Cloud_Adapter and show an error to the User.

### Requirement 18: Cloud API Error Handling

**User Story:** As an Operator, I want clear, safe behavior when the cloud API misbehaves, so that I am never misled about the state of my resources.

#### Acceptance Criteria

1. IF a Cloud_Adapter read request fails, THEN THE State_Sync SHALL retry the request with exponential backoff starting at 1 second, for at most 5 attempts per Refresh_Interval.
2. WHILE read requests to a Cloud_Connection are failing, THE Hall_Renderer SHALL keep showing the last known Inventory and Power_States for that Cloud_Connection's Data_Halls together with the time of the last successful refresh.
3. IF the Cloud_Adapter returns an error for an Operation request, THEN THE Operation_Service SHALL set the Operation_Status to Failed without automatically resubmitting the Operation.
4. IF an Operation request to the Cloud_Adapter receives no response within 30 seconds, THEN THE Operation_Service SHALL keep the Operation In_Progress and determine the outcome from subsequent state refreshes until the Operation_Timeout.
5. IF a cloud provider returns a rate-limit response, THEN THE Cloud_Adapter SHALL pause requests to that provider for the retry period the provider indicates, or for 10 seconds when the provider indicates no retry period.
6. THE Operation_Service SHALL classify each Operation failure into exactly one Error_Category.
7. IF the target of an Operation no longer exists at the provider, THEN THE Operation_Service SHALL set the Operation_Status to Failed with the Not_Found Error_Category and request a refresh of the target's Server.
8. IF a Cloud_Connection is marked Unavailable, THEN THE Hall_Renderer SHALL show a banner naming the Cloud_Connection on every Data_Hall of that Cloud_Connection.
9. WHILE a Cloud_Connection is marked Unavailable, THE State_Sync SHALL continue refreshing every other Cloud_Connection at the Refresh_Interval.

### Requirement 19: Rendering and Backend Performance

**User Story:** As an Operator, I want the hall to load and move smoothly on an ordinary laptop, so that walking the hall is practical during day-to-day work.

#### Acceptance Criteria

1. WHILE showing a Data_Hall of up to 2,000 Host_Servers and 20,000 VM_Servers on Reference_Hardware, THE Hall_Renderer SHALL render an average of at least 30 frames per second, measured over 60 seconds of continuous navigation.
2. WHEN a User opens a Data_Hall of up to 22,000 Servers on Reference_Hardware over a 50 Mbps connection, THE Hall_Renderer SHALL show a navigable Hall_View within 15 seconds.
3. WHEN a State_Sync update changes up to 1,000 entities, THE Hall_Renderer SHALL show all of the changes within 1 second of receipt.
4. IF the Hall_Renderer frame rate stays below 20 frames per second for 10 consecutive seconds, THEN THE Hall_Renderer SHALL offer the User a reduced-detail mode and the Fallback_View.
5. WHEN the Rackwalk_Client requests the Layout and state of a Data_Hall of up to 22,000 Servers, THE Rackwalk_Backend SHALL respond within 3 seconds.
6. WHILE 50 Users are connected, THE State_Sync SHALL deliver each update to every connected Rackwalk_Client within 2 seconds of the Rackwalk_Backend receiving the update.

### Requirement 20: Accessibility and Fallback View

**User Story:** As a User who cannot use the 3D view, I want an accessible alternative with the same information and controls, so that I can do my job with any supported browser or assistive technology.

#### Acceptance Criteria

1. IF the browser lacks WebGL 2 support, THEN THE Rackwalk_Client SHALL show the Fallback_View and a message stating that the Hall_View requires WebGL 2.
2. WHEN the User activates the view toggle, THE Rackwalk_Client SHALL switch between the Hall_View and the Fallback_View while keeping the current Data_Hall and the Selected_Server.
3. THE Fallback_View SHALL present the hierarchy of Data_Halls, Rows, Racks, and Servers, labeling each Rack as a Host_Rack or a VM_Rack and each Server as a Host_Server or a VM_Server, with each entity's Health_State and, for VM_Servers, the Power_State.
4. THE Fallback_View SHALL show, for each Host_Server, the VMs that the Host runs, and, for each VM_Server, the Host that runs the VM.
5. THE Fallback_View SHALL offer, for each listed Associated_Server, a control that moves focus to that Server's entry in the hierarchy.
6. THE Fallback_View SHALL offer the same Operations, Confirmation_Dialog, and notifications as the Front_Panel.
7. THE Fallback_View SHALL show, for every Inventory, the same set of entities, Health_States, Power_States, and Hosting_Associations as the Hall_View.
8. THE Fallback_View SHALL conform to WCAG 2.1 Level AA.
9. THE Navigation_Controller SHALL support keyboard-only operation of movement, Server selection, clearing the selection, Front_Panel interaction, Association_Panel go-to controls, and Operations in the Hall_View.
10. WHILE the Hall_View has keyboard focus, WHEN the User presses Tab, THE Navigation_Controller SHALL move focus to the next Server in Row, Rack, and Rack_Slot order and turn the camera to face that Server.
11. WHEN focus moves to a Server in the Hall_View, THE Hall_Renderer SHALL announce the Server type (Host or VM), the entity name, the Health_State, and, for VM_Servers, the Power_State through a screen-reader live region.
12. WHEN a Server becomes the Selected_Server, THE Hall_Renderer SHALL announce the count of Associated_Servers through the screen-reader live region.
13. WHERE the operating system or the User's Rackwalk settings request reduced motion, THE Hall_Renderer SHALL replace blinking indicators with static icons and replace animated camera moves with instant moves.
14. THE Hall_Renderer SHALL show all text in Hall_View overlays with a contrast ratio of at least 4.5:1 against the text background.
