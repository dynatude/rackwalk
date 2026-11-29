# Bugfix Requirements Document

## Introduction

**Low Equipment Not Visible.** Equipment of any Equipment_Kind in low Rack_Slots cannot be seen in the Hall_View, because the camera can neither back away far enough from the Rack nor look down. The bug is provider-neutral and applies to every Rack_Kind: any Rack whose Equipment sits only in low Rack_Slots looks empty, and the lower part of every Rack is out of view in every Data_Hall.

**Reported case.** With a real AWS Cloud_Connection (`aws-demo` in `packages/backend/config/demo.json`, Compute_Extension only, default Host_Slots_Per_Rack 20, VM_Slots_Per_Rack 40, Racks_Per_Row 20), the Hall_View of the Data_Hall `aws-demo:us-east-1` draws its one VM_Rack empty. The backend reports no read or authentication errors, `GET /api/data-halls/aws-demo%3Aus-east-1` returns 200 with both VMs in `rows[0].racks[].placements`, and the Health_Summary shows "VM_Servers: Healthy 2", so the client hall state holds both VM_Servers. The Layout_Mapper fills a new VM_Rack from Rack_Slot 1 up, so the 2 VM_Servers sit in Rack_Slots 1 and 2, 0 to 0.10 m above the floor. Simulated halls fill their VM_Racks, so their upper VM_Servers show and the bug went unnoticed.

**Root cause (found by the exploration test, task 1).** The VM_Servers are drawn correctly but lie outside the camera's view. The camera has a fixed eye height of 1.6 m, no pitch, and a 60° vertical field of view, so from a distance d in front of a Rack face it sees that face only down to a height of 1.6 − d × tan 30°. Every aisle is 1.2 m wide, so the Walkable_Area stops the camera at most about 1.2 m from a Rack face, from where the lowest height in view is about 0.91 m. From the centre of the aisle, 0.6 m from the face, it is about 1.25 m, and the Go_To_Control, search results, the Next_Issue_Control, and the face-the-other-panel key put the camera there. Rack_Slots 1 to 18 of a 40-slot VM_Rack are never in view.

**Effect.** This hides every VM of a sparse AWS or Azure hall, which is the main view of Rackwalk for both Production_Adapters (Assumption 2: their halls hold VM_Racks only), and the lower part of every Rack in every hall.

**Chosen fix (user decisions).** Two changes, both part of this fix:
- Every aisle along a Rack face becomes 3.0 m wide, the end aisles between a column's outer end and the side wall included, through one default aisle width. From about 2.8 m (1.6 / tan 30° ≈ 2.77 m) the level view reaches the floor at the Rack face, and 3.0 m stays within the 3 m Interaction_Distance. Hall-view Requirement 1, criterion 9 asks for aisles of at least 1.2 m, so it still holds.
- The camera gains a pitch, so the User can look up and down by pointer and by keyboard, and every move that faces a panel aims at that panel.

The Interaction_Distance stays 3 m. Filling Racks from the top Rack_Slot down is out of scope, and the Rackwalk_Backend stays unchanged.

**Dropped criterion.** The first revision of this document had a criterion that AWS-shaped VMs, with entity keys holding `:` and `/` and without `vcpuCount` and `memoryBytes`, are drawn. Task 1 refuted the hypotheses behind it, and the existing hall-view tests already cover it: the draw path in `packages/client/src/render-model/` and `packages/client/src/renderer/` reads neither field, and `packages/client/src/panels/panel-content.test.ts` checks that VM details leave both fields out when the entity lacks them. The criterion is therefore dropped.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN Equipment sits in low Rack_Slots of a Rack (below about 0.91 m above the floor) and the User walks back from that Rack's face along the aisle THEN the Walkable_Area stops the camera about 1.2 m from the face, at the facing Row or at the wall, and that Equipment stays below the view from every point of the aisle, while the Health_Summary counts it

1.2 WHEN the User stands in an aisle and wants to see a lower part of the facing Rack THEN the camera cannot look down: vertical pointer movement in Pointer_Look_Mode does nothing, no key tilts the view, and from the aisle centre (0.6 m from the face) every Rack_Slot below about 1.25 m stays below the view

1.3 WHEN the open Data_Hall is `aws-demo:us-east-1`, with its 2 VM_Servers in Rack_Slots 1 and 2 of one VM_Rack THEN the Hall_View shows no plate, Status_LED, VM_Marker, or Power_Indicator of those VM_Servers from any point of the front aisle or the rear aisle, and the VM_Rack looks empty

1.4 WHEN Components whose Panel_Face is rear sit on Equipment in low Rack_Slots THEN the Hall_View shows neither those Components nor the rear Status_LED of that Equipment from any point of the rear aisle

1.5 WHEN the User activates the Go_To_Control of an Equipment item or Component in a low Rack_Slot, selects a search result for one, activates the Next_Issue_Control or the Rear_Panel control of the details for one, presses Tab onto its panel, or presses the face-the-other-panel key on it THEN the camera moves to face the panel from the aisle centre, level, and the panel stays below the view, so the move shows nothing of the target

### Expected Behavior (Correct)

2.1 WHEN the Hall_Renderer lays out any Data_Hall without explicit aisle widths THEN the system SHALL make every aisle along a Rack face 3.0 m wide: each shared front-to-front aisle, each shared back-to-back aisle, the outermost aisle of each column, and the end aisle between each column's outer end and the side wall

2.2 WHEN the User stands in the aisle in front of any Rack face THEN the system SHALL offer a point of that aisle in the Walkable_Area, at most Interaction_Distance from the Rack face measured on the floor, from which the full height of the Rack in front of the camera (0 to 2.0 m) is in view with the camera level

2.3 WHEN the Hall_View has keyboard focus or Pointer_Look_Mode is active THEN the system SHALL let the User tilt the view up and down within a fixed range around level, by vertical pointer movement in Pointer_Look_Mode and by a look-up key and a look-down key, and level it again with a key, so that from the aisle in front of a Rack the User can bring every Rack_Slot of that Rack into view, and SHALL list those keys in the Keyboard_Help

2.4 WHEN the Navigation_Controller faces the Front_Panel or the Rear_Panel of an Equipment item for the Go_To_Control, a search result, the Next_Issue_Control, the Rear_Panel control of the details, Tab, or the face-the-other-panel key THEN the system SHALL place the camera in the Walkable_Area within Interaction_Distance of that panel and aim it at the panel, so that the panel is in view whatever its Rack_Slot

2.5 WHEN the open Data_Hall is `aws-demo:us-east-1` THEN the Hall_Renderer SHALL draw both VM_Servers in Rack_Slots 1 and 2 with their plates, Status_LEDs, VM_Markers, and front Power_Indicators, seen from the point of 2.2 and seen from the aisle centre with the view tilted down, from the front aisle and from the rear aisle

2.6 WHEN the User sees the rear face of a Rack from the point of 2.2, or with the view tilted down from the rear aisle THEN the system SHALL show the rear Status_LED and VM_Marker of every Equipment item of that Rack, in every Rack_Slot, and its Components whose Panel_Face is rear wherever the Component_Draw_Distance and the View_Layers let them be drawn

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the open Data_Hall comes from a Simulated_Adapter connection, with Host_Racks, VM_Racks, and Hosting_Associations THEN the system SHALL CONTINUE TO draw the same Host_Servers and VM_Servers with the same instance data relative to their Rack, with only the Row positions in the Data_Hall changed

3.2 WHEN an Equipment item lies outside the view, or its placement, entity, Rack, or Row is not held in the client hall state THEN the system SHALL CONTINUE TO leave it undrawn

3.3 WHEN any Data_Hall is open THEN the system SHALL CONTINUE TO draw Racks, Rack_Beacons, and the Health_Summary as before, with the Racks and Rack_Beacons at the new Row positions

3.4 WHEN the Rackwalk_Backend serves the Layout and state of any Data_Hall THEN the system SHALL CONTINUE TO return the same response

3.5 WHEN a Data_Hall holds Equipment of Equipment_Kinds of other Extensions, such as Switch_Equipment or Generic_Equipment THEN the system SHALL CONTINUE TO draw that Equipment with the same instance data relative to its Rack

3.6 WHEN any Data_Hall is laid out THEN the system SHALL CONTINUE TO use the same Rack size (0.6 m wide, 1.2 m deep, 2.0 m tall), the same Rack_Slot heights, the same Rack order within each Row, the same alternation of Row facing, and the same cross aisle between the two columns

3.7 WHEN any Data_Hall is laid out THEN the system SHALL CONTINUE TO satisfy the Rack_Beacon sight-line property of hall-view (Property 2): from each of the four level viewpoints of every Row, some part of the light band of each Rack_Beacon in that Row is unblocked

3.8 WHEN a Data_Hall opens THEN the system SHALL CONTINUE TO place the Hall_Entrance on the cross aisle, keep every aisle reachable by walking from it, and have `clampToWalkable` return the nearest point of the Walkable_Area

3.9 WHEN the Navigation_Controller faces the Front_Panel or the Rear_Panel of an Equipment item THEN the system SHALL CONTINUE TO place the camera in the Walkable_Area within Interaction_Distance of that panel, on the panel's normal through the centre of the Equipment item

3.10 WHEN the Benchmark_Walk is built for a Data_Hall THEN the system SHALL CONTINUE TO define it as hall-view defines it, with the camera level and facing along the path, and with its rear-aisle leg within Interaction_Distance of the Rear_Panels

3.11 WHEN the Overview_Map is open THEN the system SHALL CONTINUE TO show every Rack of the Data_Hall and the camera position and heading, with a marker that depends on the heading only

3.12 WHEN the hall layout is given an explicit aisle width THEN the system SHALL CONTINUE TO use that width, raised to the 1.2 m minimum of hall-view Requirement 1, criterion 9 when it is smaller, and give the same layout as before

3.13 WHEN the User opens a Data_Hall from the Hall_Selector, or a search result opens another Data_Hall at its Hall_Entrance THEN the system SHALL CONTINUE TO place the camera at the Hall_Entrance as before, level

3.14 WHEN the camera is level THEN the system SHALL CONTINUE TO give the same results as before for every view test, cull, and draw set (frustum culling, face orientation, `faceIndicators`, `drawnEquipment`, `visibleComponents`, `visibleLinks`), for the pointer ray and picking, and for the projection of the focused item's tooltip

3.15 WHEN the User walks with the movement keys, picks a point on the Overview_Map, or turns in Pointer_Look_Mode by horizontal pointer movement THEN the system SHALL CONTINUE TO move along the floor by the heading only and turn the heading as before, keeping the current tilt of the view

3.16 WHEN a Layout change moves the camera out of the Walkable_Area THEN the system SHALL CONTINUE TO clamp the camera to the nearest point of the Walkable_Area, keeping its heading and the tilt of its view

3.17 WHERE the operating system or the Rackwalk_Settings request reduced motion THEN the system SHALL CONTINUE TO replace animated camera moves with instant moves, including the change of tilt that such a move makes

3.18 WHEN the User presses any key of the hall-view keyboard map (hall-view design choice 13), or the Focus_Switch_Key THEN the system SHALL CONTINUE TO run the same command as before
