# Bugfix Requirements Document

## Introduction

**Component Labels and Marker Overlap.** Two defects in how the Hall_Renderer draws Components on Equipment faces in the Hall_View. Both are provider-neutral and apply to Components of every Component_Kind on Equipment of every Equipment_Kind. They were found by reading the code of `packages/client` and computing positions, not by rendering.

**Bug 1: Component labels never show.** No drawn Component shows its label, so the plain marker of a Component_Kind without an appearance shows without the Component_Kind's name (hall-view Requirement 10, criterion 3), and no Component shows the fields that its Extension_Declaration marks for display (Requirement 10, criterion 4). Design choice 15 asks for a label of 9 mm em height below each marker. The rendering spike (`spikes/hall-renderer/`) shows labels such as "Up 25G" beside every port.

**Root cause of Bug 1.** The label centre is the Component position, which stands `COMPONENT_FACE_OFFSET` (5 mm) off the Equipment face (`geometry/component-position.ts`), moved back toward the face by `LABEL_FACE_OFFSET − COMPONENT_FACE_OFFSET` (`render-model/component-instances.ts`, `LABEL_FACE_OFFSET = 0.001`). The label therefore stands 1 mm off the face. The face plate stands 1.5 mm off the face (`PLATE_OFFSET` in `render-model/equipment-instances.ts`), and its material also has a polygon offset toward the camera (`PLATE_POLYGON_OFFSET = 1` in `renderer/equipment-layer.ts`). The label's text material (`TextQuads` in `renderer/glyph-atlas.ts`) has no polygon offset and the default depth test, so the plate hides every label. On a 1U VM_Server face (50 mm tall) the label spans 9 to 18 mm below the face's centre line and the plate reaches 24 mm below it, so the whole label is covered. The header of `equipment-instances.ts` states that the plate and the indicators stay closer to the face than the Components. The markers keep to this; their labels do not.

**Bug 2: Component markers overlap the VM_Marker and the face indicators.** The Component grid spans 90% of the face width, centred on the face (`COMPONENT_GRID_WIDTH_SHARE = 0.9` in `geometry/component-position.ts`; `markerSize` in `component-instances.ts` uses the same share). It ignores what `faceInstances` in `equipment-instances.ts` lays out from the left edge of the face: the Status_LED, its Health_State icon, and on a VM_Server the VM_Marker's hatch band and the letters "VM". It also ignores the Power_Indicator on the right edge of a VM_Server's front and the face label of a plain unit or an appearance.

**Measured case.** On a VM_Server face of a 40-slot VM_Rack (0.6 m by 0.05 m), in face coordinates from the centre: Status_LED −0.288 to −0.268 m, icon −0.262 to −0.242 m, hatch band −0.236 to −0.156 m, and the "VM" text from −0.150 m at a 30 mm em. The VM_Marker is on both faces, and Virtual_Interfaces sit on the rear. With one Component the marker sits at the centre, clear of the VM_Marker. With two, the left marker spans −0.143 to −0.127 m, on the "VM" letters, and since the marker (2 to 8 mm off the face) stands in front of the text (3.5 mm), it covers them. With three or four, the leftmost marker centre is at −0.18 m or −0.2025 m, on the hatch band. A Host_Server face of a 20-slot Host_Rack (0.6 m by 0.1 m, no hatch band) with 8 Network_Ports stays clear of the icon by 3 mm (leftmost marker edge −0.239 m, icon edge −0.242 m), but only by chance of the numbers. The spike reserves a Component band from 0.09 m past the viewer's left edge (`COMP_U0` and `COMP_UW` in `spikes/hall-renderer/rw-scene.js`). The product's Status_LED, icon, hatch band, and "VM" text reach about 0.19 to 0.2 m from the left edge, so the spike's offset is not enough.

**Effect.** Users cannot read Component names or display fields on the Equipment and must point at each Component or open the Interactive_Mode panel to learn which port or interface it is. On every VM_Server with two or more Components on a face, the markers hide part of the VM_Marker, which is the shape-and-text cue that tells VM_Servers from Host_Servers without colour (hall-view Requirement 1, criteria 4 and 5).

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN a View_Layer is on and the Hall_Renderer draws a Component on its Equipment face THEN the Hall_View shows no label for that Component from any viewpoint, because the label lies behind the face plate and the depth test hides it

1.2 WHEN the Hall_Renderer draws a Component of a Component_Kind whose named appearance the Rackwalk_Client does not provide THEN the Hall_View shows the plain marker without the Component_Kind's name

1.3 WHEN the Hall_Renderer draws a Component of a Component_Kind for which the Extension_Declaration marks fields for display THEN the Hall_View shows neither the label nor the value of any of those fields on or beside the Component

1.4 WHEN a face of a VM_Server holds two or more Components THEN the Hall_Renderer draws the leftmost Component marker over the VM_Marker: over the letters "VM" with two Components and over the hatch band with three or four

1.5 WHEN a face of any Equipment item holds Components THEN the Hall_Renderer spreads them over 90% of the face width centred on the face without regard to the Status_LED, the Health_State icon, the face marker, the Power_Indicator, or the face label of that face, so that, depending on the number of Components and the face size, a marker or its label lands on one of them

### Expected Behavior (Correct)

2.1 WHEN a View_Layer is on and the Hall_Renderer draws a Component on its Equipment face THEN the system SHALL show the Component's label below its marker at the 9 mm em height of design choice 15, in front of the face plate and not hidden by it, wherever the marker is in view

2.2 WHEN the Hall_Renderer draws a Component of a Component_Kind whose named appearance the Rackwalk_Client does not provide THEN the system SHALL show the Component_Kind's name in the label of the plain marker (hall-view Requirement 10, criterion 3)

2.3 WHEN the Hall_Renderer draws a Component of a Component_Kind for which the Extension_Declaration marks fields for display THEN the system SHALL show the label and value of each such field in the Component's label, with the text "not reported" for a field that the Component does not report (hall-view Requirement 10, criterion 4)

2.4 WHEN a face of a VM_Server holds any number of Components THEN the system SHALL draw no Component marker or label over any part of the VM_Marker on that face, the hatch band and the letters "VM" both included

2.5 WHEN a face of any Equipment item holds any number of Components THEN the system SHALL draw every Component marker and label of that face clear of the face's Status_LED, Health_State icon, face marker, Power_Indicator, and face label, and within the face

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the Hall_Renderer lays out the Components of an Equipment face THEN the system SHALL CONTINUE TO give each Component a position that depends only on the Layout and on which Components the Equipment item holds on that face, spread in code-unit order of their keys, in reading order (left to right, then top to bottom), whatever the order in which the Components arrived

3.2 WHEN the Link routes, the draw set, the Component_Draw_Distance test, the pointer ray and picking, the Association_Highlight, the focus marking, the Go_To_Control, and the tooltip of a Component use the Component's position THEN the system SHALL CONTINUE TO read that position from the same source as the drawn marker, so that each of them agrees with where the marker is drawn, and the pointer ray picks the Component whose marker it hits

3.3 WHEN the Hall_Renderer draws the markers of an Equipment face THEN the system SHALL CONTINUE TO fit each marker inside its cell of the face's Component grid, no larger than the largest marker edge, with no two markers of the face overlapping

3.4 WHEN the Hall_Renderer draws any Equipment item THEN the system SHALL CONTINUE TO draw its face plate, Status_LED, Health_State icon, VM_Marker, Power_Indicator, and face label with the same instance data as before: the same positions, sizes, offsets off the face, colours, and blinking of a Critical Status_LED

3.5 WHEN an Equipment face holds exactly one Component THEN the system SHALL CONTINUE TO draw that Component's marker fully on the face and in view wherever the face is in view

3.6 WHEN an Equipment face holds no Components, or the View_Layer of the Components' Extension is off THEN the system SHALL CONTINUE TO draw the Equipment item as before and draw no Component marker or label on that face

3.7 WHEN a Component lies beyond the Component_Draw_Distance of the camera, or the Reduced_Detail_Mode shortens that distance THEN the system SHALL CONTINUE TO leave the Component's marker and label undrawn

3.8 WHEN the Hall_Renderer draws a Component THEN the system SHALL CONTINUE TO draw it on the face of its Equipment that its Panel_Face names, in its named appearance where the Rackwalk_Client provides it, with the Health_State colour and icon and any state cue on the marker as before

3.9 WHEN the Hall_Renderer shows the Status_LEDs of an Equipment item THEN the system SHALL CONTINUE TO show the Equipment item's Health_State including the Health_States of its counted Components, whether or not those Components are drawn (hall-view Requirement 10, criterion 5)

3.10 WHEN a label is built for a Component THEN the system SHALL CONTINUE TO compose its text as before: the Component_Kind's name for a plain marker, the label and value of each field marked for display, the separator " · " between parts, and "not reported" for a field the Component does not report

3.11 WHEN the Rackwalk_Backend serves the Layout and state of any Data_Hall THEN the system SHALL CONTINUE TO return the same response
