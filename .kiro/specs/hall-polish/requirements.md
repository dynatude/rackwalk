# Requirements Document

## Introduction

This spec gives the Hall_View, the 3D hall and its Overlay_Panels, the look and feel of a finished product. Rackwalk is shown in demos, so the first minute matters. Today the hall draws everything that hall-view asks for and still looks unfinished beside the throwaway rendering spike in `spikes/hall-renderer/`, although both use flat shading, no textures, no shadows, and 4× multisampling. The causes found in the code are:

- A Rack is one opaque box (`rackBoxes` in `packages/client/src/render-model/static-hall.ts`), and the face shades of a box (`BOX_FACE_SHADES`) are multiplied in linear light, so the faces of a Rack differ on screen by a contrast of 1.06 to 1.07. Each Equipment face is a plate 1.5 millimeters off the Rack in almost the Rack's color (`PLATE_COLOURS.appearance` `#2f353d` on the Rack's `#30363d`), so an empty Rack looks the same as a full one.
- The floor is one slab with a lighter strip per aisle, the hall has no walls, no ceiling, and no fog, and the scene ends against a flat clear color (`#1b1f24` in `renderer/hall-renderer.ts`).
- Every Link runs on the centre line of its Cable_Tray (`geometry/link-route.ts`), so a tray shows one ribbon however many Links it carries, and every Link of one Health_State has the same color.
- Rack labels are at most 28 millimeters high and shrink further to fit identifiers such as `sim-private:sim-region-1/row-2/rack-12 · VM_Rack`. The glyph atlas (`renderer/glyph-atlas.ts`) has no mipmaps, and its font is `system-ui`, which differs between operating systems.
- A Status_LED is at most 20 millimeters (`INDICATOR_MAX_SIZE` in `geometry/face-layout.ts`), under one pixel beyond about 20 meters. The bevel, hatch, dot-grid, and port-row patterns of the face styles (`extensions/*/three-appearances.ts`) use hard thresholds in the fragment shader, and the dash patterns of Links are fixed in meters (`LINK_HEALTH_PATTERNS` in `render-model/link-instances.ts`), so both flicker beyond a few meters.
- The brightest objects in view are the unshaded Cable_Trays (`#7d8590`) and Rack_Beacon masts (`#5f6670`), while the Equipment is the darkest thing in view.
- The canvas is empty until the User picks a Data_Hall, nothing in the 3D view says where the User stands, hover and keyboard focus show only in the tooltip, highlights are depth tested so a Rack in front hides them (`renderer/highlight-layer.ts`), and `HallRenderer` draws every animation frame, also when nothing moves.
- The Overlay_Panels are one column of 360 pixels beside the canvas (`#overlay-root` in `packages/client/index.html`), the Overview_Map sits behind a button, the administration panels share the column with the panels of the hall, the controls are listed only in the Keyboard_Help at the bottom of the column, and notifications show the raw text of the recorded reason, such as `web-01: Health_Rule compute-status-fault; status = fault` (`health/reasons.ts`).

This spec covers:

- Racks drawn as frames that hold separate units, empty Rack_Slots that look empty, Rack_Kinds that can be told apart, and Equipment that is recognisable by its shape (Requirements 2 and 3);
- quantities on the unit and Color_By_Modes (Requirement 4);
- a room with depth and an end, light and grounding, a visual hierarchy in which trays recede and health stands out, and cables that read as cables (Requirements 5 to 8);
- text, signs, Status_LEDs, and fine detail that stay readable and steady (Requirement 9);
- deliberate interaction, the arrival in a Data_Hall, and clear start, loading, empty, and error states (Requirement 10);
- the hierarchy of the Overlay_Panels, readable notifications, and a Legend (Requirements 11 and 12);
- finding what is out of view, filtering, more ways to move, change feedback, a Settings_Panel, shareable links, copying identifiers, links to the provider's console, presentation aids, drawing only when needed, sound, and forced colors and increased contrast (Requirements 13 to 23);
- the marks of the Zone_Blocks and the Regional_Block of hall-view Requirement 11 on the floor and on the Overview_Map, the zones on the Rack tops and the dimmed Links of the Overhead_View (Requirement 28), the block in the Position_Readout (Requirement 10), and the Block_Aisles left out of the Cold_Aisles and Hot_Aisles (Requirement 5);
- the backend changes that the look needs: filling Racks from the middle, tags on Hosts and VMs, and measured activity (Requirements 24 to 26);
- the performance budget and what the Reduced_Detail_Mode does with each new effect (Requirement 27);
- the additions of 2026-12-03, which make each unit recognisable, make it look and behave like a solid object, and let an Operator power a VM on or off at the unit itself (Requirements 29 to 46, described under "The additions of 2026-12-03" below).

This spec builds on hall-model (#[[file:.kiro/specs/hall-model/requirements.md]]), hall-view (#[[file:.kiro/specs/hall-view/requirements.md]]), access-and-audit (#[[file:.kiro/specs/access-and-audit/requirements.md]]), vm-operations (#[[file:.kiro/specs/vm-operations/requirements.md]]), administration (#[[file:.kiro/specs/administration/requirements.md]]), network-topology (#[[file:.kiro/specs/network-topology/requirements.md]]), and generic-resources (#[[file:.kiro/specs/generic-resources/requirements.md]]), all of which are implemented in `packages/`. The results of the rendering spike are in `.kiro/specs/hall-view/rendering-spike.md`. The product overview, the Extension model, the assumptions, and the shared glossary are in #[[file:.kiro/steering/rackwalk-product.md]].

### Measurement conventions

"Polished" cannot be tested, so every goal of this spec is a measurement. Unless a criterion names other conditions:

- A size in pixels is measured at the Reference_Resolution. One pixel then covers about 1.07 millimeters for each meter between the camera and the surface, so a feature of w millimeters at d meters is about 0.935 × w / d pixels wide.
- A contrast between two surfaces is the On_Screen_Contrast of their On_Screen_Colors at 3 meters from the camera under Base_Lighting, with the Reduced_Detail_Mode inactive and the Color_By_Mode None.
- Reduced motion is requested where the operating system or the User's Rackwalk_Settings request it (hall-view Requirement 9, criterion 5). Every new animation of this spec has a reduced-motion form.
- Every new effect of this spec has a stated treatment in the Reduced_Detail_Mode, which the table of Requirement 27 collects.

The marks to reach for the Rack contrasts are the ratios that the user measured in the spike: 1.35 between a Rack's front and side, 1.29 between a Rack's top and front, and 1.35 between a unit and the Rack frame.

- A contrast of an Equipment face is measured on a unit that is not under the pointer, has no keyboard focus, and is not the Selected_Item, so that its Text_Windows are unlit (Requirement 31, criterion 14).
- A face height is the height of the Equipment face: the height of the Equipment item's Rack_Slots less the 4-millimeter gap between the boxes of neighbouring Rack_Slots. A face of one Rack_Slot of a VM_Rack of 30 Rack_Slots is 56 millimeters tall, of a Rack of 40 Rack_Slots 41 millimeters, of a Host_Rack of 20 Rack_Slots 86 millimeters, and of a Rack of 48 Rack_Slots, the most that any Rack_Kind allows, 33.5 millimeters (decisions item 94).

### Zone_Blocks

hall-view Requirement 11 places the Rows of each Availability_Zone in a Zone_Block and the Rows that hold no Availability_Zone in the Regional_Block, with a Block_Aisle between each two neighbouring blocks and the cross aisle through every block. In this spec, the terms Zone_Block, Regional_Block, and Block_Aisle, the word block, the cross aisle, the near side and the far side of the cross aisle, along the hall, and across the hall have the meanings that the hall-view Introduction and glossary give them. Every criterion of this spec that names Rows, aisles, or the cross aisle applies to the geometry of hall-view Requirement 11. Requirement 28 states the marks of the blocks, Requirement 10, criteria 14, 19, and 20 state the block in the Position_Readout, and Requirement 5, criteria 2 to 4 and 14 keep the Block_Aisles out of the Cold_Aisles and Hot_Aisles (decisions items 53 to 62).

### The additions of 2026-12-03

Rackwalk is shown in demos, and Operators identify equipment from the aisle. Before these additions every unit was two flat painted plates, every unit of a kind looked the same, no Host or VM carried its name, and nothing on a unit could be operated directly. The user's request of 2026-12-03 adds fourteen changes, which Requirements 29 to 46 state:

- a Face_Design for each type of unit, with the entity's name on the face (Requirements 29 and 30) and every text in a Text_Window of its own (Requirement 31);
- the face marker without its band, as the Pattern_Zone with a Kind_Tag (Requirement 32), Sealed_Units for managed services (Requirement 33), and faces for the Switches that stand for subnets and virtual networks (Requirement 34);
- a Type_Code and a Type_Accent that tell types and name stems apart (Requirement 35);
- the Power_Button, which powers a VM on or off at the unit and shows its Power_State and CPU activity (Requirements 36 and 37);
- Racks that read as solid, with a Rack_Core and painted relief (Requirement 38), 1.0 meter deep (Requirement 39), and VM_Racks of 30 Rack_Slots (Requirement 40);
- the Zone_Label before the Row number on signs and overlays (Requirement 41);
- highlights drawn on the camera's side of a unit only, with one outline for each unit and a Focus_Outline for the keyboard (Requirements 42 and 43);
- a hall whose sides fit its longest Row, with the Free_Rack_Positions marked on the floor (Requirement 44);
- a click on the floor that lands at a sensible place, shown first by the Landing_Mark (Requirement 45);
- the Legend, the performance budget, and the Reduced_Detail_Mode for all of them (Requirement 46).

Where an addition needs a criterion of this spec changed, the criterion carries the new wording and decisions item 92 records the wording before 2026-12-03: Requirement 1, criterion 6, Requirement 3, criteria 4, 5, 8, and 11, Requirement 5, criterion 4, Requirement 9, criterion 4, Requirement 10, criteria 1, 2, and 14, Requirement 11, criterion 8, Requirement 13, criterion 9, Requirement 15, criterion 10, Requirement 24, criteria 5 and 6, and the glossary entries Base_Lighting and Decoration. Where an addition needs a criterion of another spec or a text of the product context changed, decisions items 87 to 91 give the proposed wording, and the other spec and `.kiro/steering/rackwalk-product.md` stay as they are until the user confirms it. The out-of-scope list of the request applies to these additions: the Rack_Slot counts of the Rack_Kinds other than the VM_Rack, the heights of Equipment in Rack_Slots, the Layout_Mapper apart from Requirement 24, criteria 5 and 6, and Requirement 40, Health_Rules, the first-person camera apart from Requirement 45, new Operations, the Fallback_View, and the network data behind the Switches that stand for networks, which network-topology owns.

### Decoration does not look like data

Anything that the Hall_Renderer draws with no Inventory data, Layout data, or Health_State behind it is Decoration. Decoration stays visually quiet, cannot be selected, and never covers a Hall_Item (Requirement 1, criteria 6 to 8). The Cable_Trays and the Rack_Beacon masts are not Decoration, because hall-view requires them, and they recede by Requirement 7.

### Architecture rules

- The client core stays pure (hall-view design choice 3): the shading model, the geometry, the Floor_Guide, the Filter match, the View_Link codec, the Legend model, and the Middle_Out_Order are pure functions with no `three`, no DOM, and no clock.
- A look belongs to an Extension's client part (hall-view design choice 9): the Compute client part in `packages/client/src/extensions/compute/`, the Network client part in `packages/client/src/extensions/network/`, and the Generic client part in `packages/client/src/extensions/generic/`. A Rack_Kind's look in the hall is registered with the Rack_Kind's Overview_Map appearance, so no new appearance identifier is needed in any Extension_Declaration.
- Drawing, picking, Component positions, Link routes, highlights, and the camera poses that face a panel read one hall geometry, so they agree when units gain depth (Requirement 1, criteria 4 and 5).
- The browser talks only to the Rackwalk_Backend (Assumption 4): fonts, icons, and sounds are bundled at build time or generated in the browser (Requirement 1, criterion 1).

### Criteria in force

This spec keeps the criteria in force of hall-view Requirement 1, criteria 2 to 6, 10, and 11, Requirement 3, criteria 1 to 6, 17, and 18, Requirement 9, criteria 5 and 6, Requirement 10, and Requirement 11, of generic-resources Requirement 5, criterion 2, and of network-topology Requirement 10. Where a goal of this spec needs a criterion in force changed, the change is an item of `.kiro/specs/hall-polish/decisions.md` with the criterion cited, the proposed wording, and the reason: items 1 to 16. The user confirmed items 1 to 16 on 2026-11-30, and the criteria that items 1 to 15 cite carry the proposed wording in the other specs, so the criteria of this spec that the items name no longer wait. The sight-line argument for Rack_Beacons in the header of `packages/client/src/render-model/static-hall.ts` and hall-view design.md, Property 2, still hold with the changed Rack top (Requirement 2, criterion 13). The additions of 2026-12-03 need hall-view Requirement 2, criterion 3 and Requirement 11, criteria 20 to 22 changed (decisions items 88 and 89), and the bugfix `component-labels-and-marker-overlap`, criteria 2.4 and 2.5, reworded (decisions item 90). Requirement 44 waits for item 88, Requirement 45, criterion 1 waits for item 89, and Requirement 32, criterion 8 waits for item 90, until the user confirms them. The sight-line argument holds with the shallower Rack of Requirement 39 (decisions item 93).

### Out of scope

- The Fallback_View, which keeps its own presentation (fallback-view), and new Operations.
- The cost of each resource (decisions item 38) and the relationships of Generic_Resources (decisions item 40), which are deferred.
- Equipment shapes taller than the Equipment_Kind's height in Rack_Slots, which would change the Layout (decisions item 42).

### Dependencies

1. **Appearance registry** (covered). `render-model/appearances.ts` registers each Extension's client part through `registerClientPart`, and `resolveAppearance` gives each kind its appearance or the plain fallback (hall-view design choice 3). Requirements 2, 3, 4, 8, and 12 extend the appearances that the client parts register.
2. **Hall geometry** (covered). `geometry/place-hall.ts` places Rows, Racks, Equipment, aisles (`AisleSegment` with its `face`), Cable_Trays, and Row signs, and `geometry/face-layout.ts` and `geometry/component-position.ts` give the Component_Area of each face (hall-view design choices 4 and 11). Requirements 2, 5, 7, 8, and 13 change the geometry through these modules only.
3. **Change sets** (covered). `HallChangeSet` in `state/displayed-state.ts` names the Racks, Equipment items, entities, Components, and Links that each State_Sync update touched (hall-view design choice 25). Requirements 14, 16, and 21 read it.
4. **Key map and Keyboard_Help** (covered). `input/key-map.ts` holds every Hall_View key binding and builds the Keyboard_Help from the same table (hall-view Requirement 9, criterion 9). Requirements 10, 15, 20, and 22 add keys to it.
5. **Rackwalk_Settings** (covered). `rackwalkSettingsSchema` in `packages/contract/src/settings.ts` checks each `PUT /api/settings` body and each stored row of `user_settings` (`STORED_SETTINGS_SCHEMA_VERSION` 1 in `packages/backend/src/storage/sqlite-storage.ts`; access-and-audit Requirement 1, criteria 15 and 16). Requirement 17 adds fields.
6. **Sign-in return path** (covered). `GET /auth/sign-in?returnTo=` keeps the path and the query, at most 2,048 characters (`safeReturnTo` in `packages/backend/src/auth/return-to.ts`), and drops the fragment. Requirement 18 relies on it.
7. **Benchmark** (covered). `bench/benchmark-walk.ts` computes the Benchmark_Walk, and `npm run bench:client` runs it against the `fixture`, `generic`, and `network` profiles of `packages/backend/bench/support/scale-hall.ts` (hall-view design choice 26). Requirements 20 and 27 use them.
8. **Layout_Mapper** (covered). `packages/backend/src/layout/map-layout.ts` places new Equipment in the lowest free run of Rack_Slots (`firstFreeRun`) and the first Equipment item of a new Rack in Rack_Slot 1. Requirement 24 changes the order of the Rack_Slots.
9. **Declarations and Provider_Supports** (covered). The Compute_Extension is declared in `packages/backend/src/extensions/compute.ts`, the Generic_Extension in `packages/extension-generic/src/declaration.ts`, and the Network_Extension in `packages/extension-network/src/declaration.ts`. Requirements 11, 19, 25, and 26 add fields, features, summaries, and Provider_Support functions to them.
10. **Zone_Blocks** (specified, not yet built). hall-view Requirement 11 places the blocks, the Block_Aisles, and the cross aisle in the hall geometry, and its decisions item 51 names the modules that read the geometry, among them `overlays/position-readout-model.ts`, `renderer/decoration-layer.ts`, and the room of `geometry/place-hall.ts`. `availabilityZoneTints` in `render-model/color-by.ts` gives the tints of `AVAILABILITY_ZONE_TINTS` to the Availability_Zones of a Data_Hall's Rows in the order of the zone names. Requirements 5, 6, 10, 12, 20, 27, and 28 read the blocks.

### Additions to Confirm

The Additions to Confirm of this spec, items 1 to 115, are in `.kiro/specs/hall-polish/decisions.md`. Items 63 to 110 record the additions of 2026-12-03: items 63 to 86 the user's choices 1 to 24 of the request, items 87 to 91 the proposed wording for criteria of other specs and for the product context, which wait for the user's confirmation, item 92 the criteria of this spec changed in place, items 93 to 109 the details chosen without user input, and item 110 the check of the request's account of the code. Items 1 to 16 change or clarify criteria in force, and the user confirmed them on 2026-11-30, with option B for item 12. Items 17 to 36 record choices made while writing these requirements. Items 37 to 39 record the research that the user asked for, with sources. Items 40 to 46 drop or defer parts of the request, with the reason for each. Item 47 lists the findings of the audit of the code that this spec adds to the request. Items 48 to 52 record problems in these requirements found while writing and reviewing `design.md`, and the user confirmed them on 2026-11-30, with option A for items 50 and 51: Requirement 4, criterion 4, Requirement 8, criterion 4, Requirement 14, criterion 2, and Requirement 26, criteria 11 and 12 carry their proposed wording, and Requirement 21, criterion 1 keeps its words with the reading of item 48. Items 1 to 52 were added on 2026-11-30. Items 53 to 62 record the hall-polish side of the Zone_Blocks of hall-view Requirement 11, which the user decided on 2026-12-02 (hall-view decisions item 52), and the details chosen without user input to state them as criteria; they were added on 2026-12-02. Of the items up to 62, none that needed the user's confirmation is open. Items 63 to 110 were added on 2026-12-03, and items 87 to 91 are open until the user confirms their proposed wording. Items 111 to 115 record the default aisle width of 2.0 meters, which the user decided on 2026-12-03: item 111 the decision, items 112 to 114 the proposed wording for other specs and the two guarantees that no longer hold as stated at 2.0 meters, which are open until the user decides them, and item 115 the criteria of this spec changed in place.

## Glossary

Shared terms are defined in #[[file:.kiro/steering/rackwalk-product.md]]. The terms below are new in this spec.

- **Activity_Interval**: A setting of each Cloud_Connection: the period between two reads of the Activity_Values of the Cloud_Connection, in seconds. 0 turns the reads off. Configurable for a Production_Adapter to 0 or from 300 to 3,600, default 0, and for the Simulated_Adapter to 0 or from 10 to 3,600, default 60.
- **Activity_Step**: One of the three steps of the stepped `cpuUtilization` of a Running VM that the brightness of the ring of the VM's Power_Button shows: step 1 for 0 to 30 percent, step 2 for 40 to 60 percent, and step 3 for 70 to 100 percent (Requirement 37).
- **Activity_Value**: A measured value of a VM, a Virtual_Interface, or a Network_Port that changes from minute to minute, such as the CPU utilization of a VM or the traffic of a Virtual_Interface, reported in steps (Requirement 26, criterion 10).
- **Ambient_Sound**: The quiet looping sound of a data hall that the Rackwalk_Client plays while the sound is on (Requirement 22).
- **Arrival_Card**: The card that the Rackwalk_Client shows over the Hall_View when the camera reaches the Hall_Entrance of a newly opened Data_Hall, naming the Data_Hall and the keys that move the camera.
- **Arrival_Transition**: The camera move from behind the door of a Data_Hall to the Hall_Entrance with which the Hall_Renderer opens the Data_Hall.
- **Base_Lighting**: The lighting of the Hall_View without the pools of light, the floor sheen, the contact shadows, the shadows between units, and the glow of Requirement 6, without the Relief_Highlight of Requirement 38, and without fog.
- **Blanking_Panel**: The Decoration that fills one empty Rack_Slot on the front and on the rear of a Rack.
- **Block_Mark**: The marks of one block on the floor of the Hall_View: the outline of the block and the names of the block written on the floor inside the outline (Requirement 28, criteria 1 to 5). A Block_Mark is not Decoration, because the Availability_Zones of the Layout stand behind it, and Requirement 28, criterion 9 gives it the treatment of Requirement 1, criteria 6 and 8.
- **Block_Tint**: The colors that the marks of one block take. For a Zone_Block, the colors whose CIELAB hue angle lies within 5 degrees of the hue angle of the tint that the Availability_Zone Color_By_Mode gives the block's Availability_Zone in the current Data_Hall (Requirement 4, criterion 12), at a CIELAB chroma of at least 4 and less than 12, the greatest chroma that Requirement 5, criterion 3 allows the Cold_Aisle and Hot_Aisle tints, at any lightness. For the Regional_Block, the neutral colors of a CIELAB chroma of at most 2 (decisions items 54 and 55).
- **Camera_Body**: The least distance that the Navigation_Controller keeps between the camera's floor position and every Rack footprint, every Cooling_Unit, and every wall: 0.3 meters (Requirement 45).
- **Camera_Side_Face**: Of an Equipment item, for one camera position: the item's front face where the camera's position lies on the front side of the plane halfway between the item's front face and rear face or in that plane, and the item's rear face where it lies on the rear side of that plane (Requirement 42).
- **Change_Pulse**: The short neutral-colored outline that the Hall_Renderer draws on an Equipment item whose Health_State or Power_State a State_Sync update changed.
- **Client_Benchmark**: The run-once client benchmark, `npm run bench:client` (`packages/backend/bench/client/benchmark-walk.walk.ts`), which walks the Benchmark_Walk in a browser against a Data_Hall at the scale target and reports the frame rate (hall-view design choice 26).
- **Cold_Aisle**: The aisle between two neighbouring Rows on one side of the cross aisle within one block that both face the aisle with their front faces, as the `face` of each Row's `AisleSegment` that is `front` states. The outer aisles, the end aisles, the cross aisle, and the Block_Aisles are no Cold_Aisle (decisions items 27 and 60).
- **Color_By_Mode**: A mode in which the Hall_Renderer colors the faces of Equipment items by a quantity or a category in place of the neutral face color: None, VM size, Host CPU load, Host memory load, Availability_Zone, or VM CPU activity.
- **Component_Area**: The area of an Equipment face in which the Hall_Renderer lays out the face's Components, left free of the face's furniture (hall-view design choice 4, `geometry/face-layout.ts`).
- **Console_Link**: The `https` address of a resource in the AWS console or the Azure portal that a Production_Adapter builds for an entity or a Component.
- **Control_Zone**: The dark zone of a Face_Design, 90 millimeters wide, between the Pattern_Zone and the right rack ear, that holds the Status_LED with its Health_State icon and, on a VM_Server, the Power_Button (Requirement 29).
- **Cooling_Unit**: The Decoration that stands at the outer end of each Row: a cabinet as deep as the Row, no taller than a Rack.
- **Critical_Chime**: The short sound that the Rackwalk_Client plays for new Critical notifications while the sound is on (Requirement 22).
- **Decoration**: Everything that the Hall_Renderer draws with no Inventory data, Layout data, or Health_State behind it: the floor and its tiles, the walls, the ceiling, the door, the Light_Fixtures, the Cooling_Units, the Blanking_Panels, the power strips, the cable managers, the Rack_Cores, and the outlines of the Free_Rack_Positions.
- **Dimmed_Item**: A Hall_Item that the Hall_Renderer draws dimmed because the active Filter does not match it (Requirement 14).
- **Face_Design**: The painted design of the front face that every Equipment item of one appearance, or of one variant of an appearance, shares: from the viewer's left, a rack ear with one screw, the Name_Zone, the Pattern_Zone, the Control_Zone, and a second rack ear, with a vertical gradient that is lighter at the top (Requirement 29).
- **Filter**: A set of chosen values of Equipment_Kind, Health_State, Power_State, Availability_Zone, provider type, and tags, through which the User dims the Equipment items that do not match (Requirement 14).
- **Floor_Guide**: The marks that the Hall_Renderer draws on the floor along the shortest path in the Walkable_Area from the camera to the panel of the Selected_Item.
- **Focus_Outline**: The outline that the Hall_Renderer draws on the Equipment face, Component, or Link that has keyboard focus in the Hall_View.
- **Free_Rack_Position**: A Rack position of a Row beyond the Row's last Rack that the Layout_Mapper can still fill under the Racks_Per_Row in effect and that lies within the width of the Row's side of the cross aisle (Requirement 44).
- **Guided_Walk**: The walk through the current Data_Hall along the Benchmark_Walk path, with captions, that the Rackwalk_Client offers for demos.
- **Hot_Aisle**: The aisle between two neighbouring Rows on one side of the cross aisle within one block that both face the aisle with their rear faces, as the `face` of each Row's `AisleSegment` that is `rear` states. The outer aisles, the end aisles, the cross aisle, and the Block_Aisles are no Hot_Aisle (decisions items 27 and 60).
- **Hover_Outline**: The outline that the Hall_Renderer draws on the Equipment face, Component, or Link under the pointer.
- **Keyboard_Focus_Visible**: The state in which the User has moved keyboard focus in the Hall_View, or used it with a key, since the last press of a pointer button over the Hall_View (Requirement 43).
- **Kind_Tag**: The small plate with letters that names the kind of an Equipment item: VM on a VM_Server, SW on the Switch_Equipment of a physical Switch, the letters of the Virtual_Switch marker on the Switch_Equipment of a Switch that stands for a network, and the Type_Code on a Sealed_Unit. On the front face the Kind_Tag stands at the left end of the Pattern_Zone, and together with the Pattern_Zone it is the face marker of the kind; on the rear face its plate carries the marker alone (Requirement 32).
- **Landing_Mark**: The mark on the floor that shows, while the pointer rests on a floor point, where a click would end the camera's walk (Requirement 45).
- **Legend**: The Overlay_Panel that explains every color, icon shape, pattern, marker, cue symbol, and highlight style that the Hall_Renderer draws (Requirement 12).
- **Light_Fixture**: The Decoration of a light strip above an aisle.
- **Middle_Out_Order**: For a Rack of N Rack_Slots and Equipment of height h Rack_Slots, the order of the possible first Rack_Slots s, from 1 to N − h + 1, by the distance between the middle of the run, s + (h − 1) / 2, and the middle of the Rack, (N + 1) / 2, nearest first, with the higher run first between two runs at the same distance. For N = 40 and h = 1 the order is 21, 20, 22, 19, 23, and so on.
- **Name_Stem**: The leading part of an entity name without the number that ends it, as Requirement 35, criterion 9 states it, so that `web-01` and `web-02` have the Name_Stem `web` and `db-01` has `db`.
- **Name_Zone**: The zone of a Face_Design, 140 millimeters wide, right of the left rack ear, whose upper line holds the name of the entity and whose lower line holds the Quantity_Gauges or, on a Sealed_Unit, the Resource_Category_Icon and the provider type label (Requirement 29).
- **Off_Screen_Cue**: The mark at the edge of the Hall_View that points toward an item of interest that lies outside the camera's field of view, such as the Selected_Item.
- **On_Screen_Color**: The sRGB color that the Hall_Renderer writes to the canvas for a point of a surface, before the multisample resolve, as a function of the surface, the orientation of the surface, the lighting, and the distance from the camera.
- **On_Screen_Contrast**: The contrast ratio of WCAG 2.1 between the relative luminances of two On_Screen_Colors.
- **Overhead_View**: A camera mode in which the camera looks down on the Data_Hall from above the Racks (Requirement 15).
- **Pattern_Zone**: The zone of a Face_Design, 210 millimeters wide, between the Name_Zone and the Control_Zone, whose pattern tells the type of the Equipment item: drive bays, vent slits, port rows, or the flat pattern of a Resource_Category (Requirements 29, 32, 33, and 34).
- **Position_Readout**: The line of text over the Hall_View that names the Data_Hall, the block, and the place where the camera stands, such as the Row and the Cold_Aisle or Hot_Aisle, or the Block_Aisle with the two blocks that it lies between.
- **Power_Button**: The Power_Indicator of a VM_Server drawn as a round button in the Control_Zone of the front face: a cap that carries the symbol of the VM's Power_State, inside a ring whose Ring_Form shows the Power_State and, while the VM is Running, its Activity_Step. A press requests Power_On or Power_Off, or opens the Front_Panel (Requirements 36 and 37).
- **Quantity_Gauge**: A bar or a row of pips on an Equipment face whose length shows a quantity, such as the vCPU count of a VM or the CPU utilization of a Host.
- **Rack_Core**: The dark Decoration inside each Rack_Frame, between the front faces and the rear faces of the Rack's Equipment boxes, that closes the Rack, so that the gaps around the units show a shadow and nothing behind the Rack (Requirement 38).
- **Rack_Frame**: The parts of a Rack that are not Rack_Slots: the two side panels, the front and rear posts, the top cap, and the plinth.
- **Rack_Look**: The look of the Racks of one Rack_Kind in the Hall_View: a frame tint and a top-cap band. A Rack_Look is part of the Overview_Map appearance of the Rack_Kind in the Extension's client part.
- **Reference_Resolution**: A drawing buffer of 1920×1080 pixels with a vertical field of view of 60 degrees.
- **Relief_Highlight**: The highlight on the bezels and edges of a Face_Design that moves as the camera moves, computed from the positions of the Light_Fixtures and a normal map of the Face_Design (Requirement 38).
- **Resource_Category**: One of the groups compute, storage, database, network, security and identity, containers, messaging and integration, analytics, management, and other, to which the Generic client part maps each provider type of a Generic_Resource.
- **Resource_Category_Icon**: The icon of a Resource_Category, drawn for Rackwalk.
- **Ring_Form**: The drawing of the ring of a Power_Button for the VM's displayed Power_State: Lit, at the brightness of its Activity_Step, for Running; Dim for Stopped, Suspended, and Unknown; and the Pending pulse for Pending (Requirement 37).
- **Sealed_Unit**: An Equipment item that stands for a managed service: every Generic_Equipment item and every Storage_Equipment item. Its Face_Design is a closed front with the flat pattern of the Resource_Category of its provider type (Requirement 33).
- **See_Through_Outline**: The outline that the Hall_Renderer draws on the parts of a highlighted Hall_Item that other parts of the Data_Hall hide from the camera.
- **Settings_Panel**: The Overlay_Panel in which the User changes the Rackwalk_Settings (Requirement 17).
- **Short_Rack_Name**: The part of a Rack identifier after the identifier of the Rack's Data_Hall and the separator that follows it, such as `row-2/rack-12` for `sim-private:sim-region-1/row-2/rack-12`, or the whole Rack identifier where it does not begin with the identifier of its Data_Hall.
- **Short_Row_Name**: The part of a Row identifier after the identifier of the Row's Data_Hall and the separator that follows it, such as `row-2`, or the whole Row identifier where it does not begin with the identifier of its Data_Hall.
- **Start_View**: What the Hall_View area shows while no Data_Hall is open (Requirement 10, criterion 10).
- **Text_Window**: The area of a face that holds one text, such as the name in the Name_Zone, the provider type label right of the Resource_Category_Icon, or the letters of the Kind_Tag. A text is drawn inside its Text_Window only (Requirement 31).
- **Type_Accent**: The colored bar on the left rack ear of the front face and at the left edge of the rear face of each Sealed_Unit and each VM_Server, in a color taken from a fixed palette by a stable hash of the provider type of a Sealed_Unit or of the Name_Stem of a VM (Requirement 35).
- **Type_Code**: The code of one to four upper-case letters and digits that names the provider type of a Sealed_Unit on its Kind_Tag, such as S3, RDS, or SQL (Requirement 35).
- **View_Link**: The page address whose query names a Data_Hall, a camera pose, and the Selected_Item or Selected_Group_Entity, so that opening the address shows the same view (Requirement 18).
- **Viewpoint_History**: The list of the most recent camera poses before the camera moves of Requirement 15, criterion 11, to which the Back key returns.
- **Zone_Label**: The text that names an Availability_Zone to a person: the Region name, the word "zone", and the zone's name where the provider's zone name consists of digits only, as on Azure, and the zone's name otherwise (Requirement 41, criterion 1).

## Requirements

### Requirement 1: Measurements, Assets, Looks, and Decoration

**User Story:** As a developer of Rackwalk, I want every visual goal measured, every look kept in its Extension's client part, and Decoration kept apart from data, so that polish can be tested and Extensions stay pluggable.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL take every font, icon, image, and sound that the Hall_View uses from the Rackwalk build, served by the Rackwalk_Backend, or generate the font, icon, image, or sound in the browser, and SHALL request nothing from another origin.
2. THE Hall_Renderer SHALL take the look of each Equipment_Kind, Component_Kind, Link_Kind, and Rack_Kind, including every look that this spec adds, from the appearance that the client part of the kind's Extension registers under the kind's appearance identifier, or from the plain fallback where that client part registers none (hall-view Requirement 1, criteria 10 and 11).
3. THE Hall_Renderer SHALL choose no look by comparing a kind name with a fixed name, except for the VM_Marker that hall-view Requirement 1, criterion 4 puts on every VM_Server.
4. THE Hall_Renderer SHALL take the drawn boxes and faces of Equipment, the positions of Components, the routes of Links, the picking of Hall_Items, the highlight outlines, and the camera poses that face a Front_Panel or a Rear_Panel from one hall geometry.
5. FOR ALL Data_Halls, the centre of each drawn Equipment face SHALL pick that Equipment item, each Component position SHALL lie on its Equipment face within the face's Component_Area, and each Link route SHALL begin and end at the positions of the two Components that the Link connects (agreement property).
6. THE Hall_Renderer SHALL give Decoration no tooltip, no highlight, no keyboard focus, and no pointer pick, and SHALL pass a pointer pick through Decoration to the Hall_Item behind the Decoration, and to no floor point behind it, except that a pick that meets a Rack_Core ends at the Rack that holds the Rack_Core (Requirement 38, criterion 4; Requirement 45, criterion 4; decisions item 92).
7. THE Hall_Renderer SHALL draw no Decoration in the space that reaches 1.5 meters from each Equipment face into the aisle in front of that face.
8. THE Hall_Renderer SHALL draw each Decoration in colors whose CIEDE2000 color difference from each Health_State color is at least 20.

### Requirement 2: Racks That Hold Separate Units

**User Story:** As an Operator, I want each Rack to look like a frame that holds separate pieces of equipment, with empty Rack_Slots that look empty and Rack_Kinds that I can tell apart at a glance, so that I can read a Rack from the aisle.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw each Rack as a Rack_Frame of two side panels, a pair of front posts, a pair of rear posts, a top cap, and a plinth around the space that holds the Rack's Rack_Slots.
2. THE Hall_Renderer SHALL draw each Equipment item as a box of its own within the Rack_Slots that the Layout gives the Equipment item, with each face of the box set back at least 15 millimeters behind the outer plane of the posts on that face, and with at least 2 millimeters of open space between the boxes of Equipment items in neighboring Rack_Slots.
3. THE Hall_Renderer SHALL draw each Rack_Frame with an On_Screen_Contrast of at least 1.35 between its front face and its side faces.
4. THE Hall_Renderer SHALL draw each Rack_Frame with an On_Screen_Contrast of at least 1.29 between its top face and its front face.
5. WHILE the Color_By_Mode is None, THE Hall_Renderer SHALL draw the face of each Equipment item with an On_Screen_Contrast of at least 1.35 against the front face of the Rack_Frame that holds the Equipment item, for every Equipment appearance that the Rackwalk_Client provides and for the plain unit.
6. THE Hall_Renderer SHALL draw the faces of the Equipment items of a Rack, in the order of their first Rack_Slots, in two alternating shades whose On_Screen_Contrast is between 1.05 and 1.2.
7. THE Hall_Renderer SHALL fill each Rack_Slot that holds no Equipment item with a Blanking_Panel on the front and on the rear of the Rack, flush with the outer plane of the posts.
8. THE Hall_Renderer SHALL draw each Blanking_Panel darker than the front face of its Rack_Frame, with an On_Screen_Contrast between 1.1 and 1.3 against that face, and without a Status_LED, a label, a face marker, or a shape feature of an Equipment appearance.
9. WHERE the Rackwalk_Client provides the Overview_Map appearance of a Rack_Kind, THE Hall_Renderer SHALL draw each Rack of that Rack_Kind with the frame tint of the appearance's Rack_Look and with a top-cap band in the outline and pattern of that Overview_Map appearance, with pattern features at least 50 millimeters long.
10. IF the Rackwalk_Client does not provide the Overview_Map appearance of a Rack_Kind, THEN THE Hall_Renderer SHALL draw each Rack of that Rack_Kind with a neutral grey frame tint and a top-cap band in the dotted outline of the plain Overview_Map cell.
11. FOR ALL pairs of Rack_Kinds whose Rack_Looks the Rackwalk_Client provides, the CIEDE2000 color difference between the two frame tints SHALL be at least 6, and criteria 3 to 5 SHALL hold for each frame tint (invariant).
12. THE Hall_Renderer SHALL draw the number of each Rack_Slot beside the Rack_Slot on the front post and on the rear post at the viewer's left of each face, at an em height of 60 percent of the Rack_Slot height, at most 20 millimeters.
13. THE Hall_Renderer SHALL keep every part of a Rack other than the Rack's Rack_Beacon, including the Rack_Frame, the Rack labels, and the top-cap band, at or below the Rack height of 2.0 meters, so that the sight lines of hall-view Requirement 3, criterion 3 from the Row-end viewpoints of hall-view design choice 11 still reach the upper half of the light band of every Rack_Beacon of the Row (hall-view design.md, Property 2; decisions item 16).

### Requirement 3: Equipment That Is Recognisable by Its Shape

**User Story:** As an Operator, I want hosts, VMs, switches, and other resources to have shapes of their own, so that nobody takes a database for a VM.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL provide the compute-host-server appearance with a bezel, a handle at each side of the face, and a row of drive-bay outlines on the front.
2. THE Rackwalk_Client SHALL provide the compute-vm-server appearance as a one-Rack_Slot server face with a bezel, a handle at each side of the face, and a band of vent slots, together with the VM_Marker (hall-view Requirement 1, criteria 4 and 5).
3. THE Rackwalk_Client SHALL provide the network-switch appearance with rows of square port outlines across the front, together with the Switch marker (network-topology Requirement 10, criterion 2).
4. THE Rackwalk_Client SHALL provide the generic-unit appearance as the face of a Sealed_Unit (Requirement 33): a closed front without a bezel, handles, vents, drive bays, or any other part that suggests something to open, pull, or plug, with the flat pattern of the Resource_Category of the Generic_Resource's provider type, the Resource_Category_Icon of that Resource_Category, and the provider type label (generic-resources Requirement 5, criterion 2; decisions item 92).
5. THE Rackwalk_Client SHALL draw each Sealed_Unit whose provider type is a Storage_Type with the sealed face and the flat pattern of the Resource_Category storage (Requirement 33), in place of the disk-shelf variant with drive-sled outlines that this criterion gave before 2026-12-03 (decisions item 92).
6. THE Rackwalk_Client SHALL provide with the generic-unit appearance a mapping from provider types to Resource_Categories, and SHALL put each provider type that the mapping does not name in the Resource_Category other.
7. THE Rackwalk_Client SHALL draw each Resource_Category_Icon from icons drawn for Rackwalk, and SHALL use no icon of the AWS Architecture Icons or of the Azure architecture icons (decisions item 39).
8. FOR ALL pairs of the Face_Designs of criteria 1 to 4, of the ten Resource_Category patterns of Requirement 33, and of the Switch variants of Requirement 34, the two Face_Designs, each drawn at 6 meters at the Reference_Resolution under Base_Lighting with the Color_By_Mode None, SHALL differ in a region at least 3 pixels wide and 3 pixels tall in which each pixel of the one differs from the pixel at the same place of the other by an On_Screen_Contrast of at least 1.2, so that the difference shows without color perception (invariant; decisions item 92).
9. THE Hall_Renderer SHALL draw every shape feature of an Equipment item within the box of the Equipment item (Requirement 2, criterion 2), so that no shape needs more Rack_Slots than the height of the Equipment_Kind.
10. THE Hall_Renderer SHALL reserve each shape feature of a face from the face's Component_Area, so that no Component marker or label covers a shape feature (hall-view design choice 4).
11. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL draw the vent slits, the drive bays with their handle bars and lights, and the ports and uplink slots with their link lights as the average tone of their Pattern_Zone, and SHALL keep the bezel, the handles, the flat patterns of the Sealed_Units, the Resource_Category_Icon, the Status_LED, the face markers with their Kind_Tags, the Power_Button, and the Quantity_Gauges (Requirement 32, criterion 6; decisions item 92).

### Requirement 4: Quantity on the Unit and Color-By Modes

**User Story:** As an Operator, I want to see the size of each VM and the load of each host on the unit, and to color the hall by these values or by Availability_Zone, so that I can spot large, busy, or misplaced equipment from the aisle.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL provide the compute-vm-server appearance with a vCPU Quantity_Gauge of one pip for each power of two up to the VM's `vcpuCount`, from 1 pip for 1 vCPU to 8 pips for 128 or more vCPUs, and a memory Quantity_Gauge whose filled length is proportional to the base-2 logarithm of `memoryBytes` from 0.5 GiB to 2 TiB in 12 equal steps.
2. THE Rackwalk_Client SHALL provide the compute-host-server appearance with a CPU Quantity_Gauge and a memory Quantity_Gauge whose filled lengths are proportional to `cpuUtilization` and `memoryUtilization`, each rounded down to a multiple of 10 percentage points.
3. IF the entity of an Equipment item reports no value of a field that a Quantity_Gauge shows, or reports 0 for `vcpuCount` or `memoryBytes`, THEN THE Hall_Renderer SHALL draw that Quantity_Gauge as an empty outline with a question mark.
4. THE Rackwalk_Client SHALL offer the Color_By_Modes None and Availability_Zone, and, WHILE the Compute_Extension is enabled, VM size, Host CPU load, and Host memory load.
5. WHERE the Capability_Set of the current Data_Hall's Cloud_Connection includes the `vm-activity` feature of Requirement 26, THE Rackwalk_Client SHALL also offer the Color_By_Mode VM CPU activity.
6. WHILE a Color_By_Mode other than None is active, THE Hall_Renderer SHALL color the face of each Equipment item to which the mode applies from the mode's palette, and draw every other Equipment item in the neutral face color.
7. THE Hall_Renderer SHALL keep each Status_LED and each Rack_Beacon in the color of its Health_State in every Color_By_Mode (hall-view Requirement 3, criteria 1 and 2).
8. FOR ALL Color_By_Modes of a quantity, the relative luminance of the face color SHALL rise strictly with the step of the quantity, so that the mode reads without hue perception (invariant).
9. WHILE a Color_By_Mode of a quantity is active, THE Hall_Renderer SHALL draw the Quantity_Gauge of that quantity with an outline at least 2 pixels wide, so that the colored quantity also shows as a length.
10. WHILE the Availability_Zone Color_By_Mode is active, THE Hall_Renderer SHALL show on the top cap of each Rack the name of the Availability_Zone of the Rack's Row, or the statement of hall-view Requirement 1, criterion 3 for a Row that holds no Availability_Zone.
11. FOR ALL face colors of every Color_By_Mode palette, the CIEDE2000 color difference from each Health_State color SHALL be at least 15 (invariant).
12. THE Rackwalk_Client SHALL give the Availability_Zone Color_By_Mode at least 12 tints with a CIEDE2000 color difference of at least 15 between each two tints, and reuse the tints in order where a Data_Hall holds more Availability_Zones, which the top-cap text of criterion 10 then tells apart.
13. WHEN the User chooses a Color_By_Mode, THE Rackwalk_Client SHALL store the mode in the Rackwalk_Settings (Requirement 17) and apply the stored mode in every Data_Hall that the User opens, or the mode None in a Data_Hall where the stored mode is not offered.
14. THE Rackwalk_Client SHALL show the palette of the active Color_By_Mode, with the value of each step, in the Legend (Requirement 12).

### Requirement 5: A Room With Depth and an End

**User Story:** As an Operator, I want the hall to have a floor, walls, a ceiling, and a sense of distance, and I want hot and cold aisles marked, so that the hall reads as a real room and I know where I am.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw the floor of each Data_Hall as square tiles of 0.6 meters with visible joints between the tiles.
2. THE Hall_Renderer SHALL draw the floor of each Cold_Aisle with perforated tiles, a grid of round holes, and the floor of each Hot_Aisle with plain tiles, so that the two kinds of aisle differ by pattern, and draw the floor of each Block_Aisle with plain tiles in the color of the floor outside the aisles, apart from the Block_Marks of Requirement 28 (decisions item 60).
3. THE Hall_Renderer SHALL tint the floor of each Cold_Aisle and each Hot_Aisle with a cool and a warm tint whose CIELAB chroma is at most 12, and leave the floor of each Block_Aisle without either tint.
4. THE Hall_Renderer SHALL hang an aisle sign above each end of each Cold_Aisle and each Hot_Aisle, and no aisle sign above a Block_Aisle, with the lower edge of each aisle sign at least 2.7 meters above the floor, stating "Cold aisle" or "Hot aisle" and naming the Zone_Label of the Rows on both sides of the aisle once and the Short_Row_Names of those Rows (Requirement 41, criteria 4 and 5; decisions item 92).
5. THE Hall_Renderer SHALL draw walls along the bounds of the Data_Hall from the floor to the ceiling, and a ceiling at a height of at least 3.4 meters above the whole floor.
6. THE Hall_Renderer SHALL draw a door in the wall behind the Hall_Entrance, centred on the line of the Hall_Entrance's heading.
7. THE Hall_Renderer SHALL draw a Cooling_Unit at the outer end of each Row that holds Racks, and draw the Row sign of that end (hall-view Requirement 1, criterion 3) on the Cooling_Unit's end face.
8. THE Hall_Renderer SHALL place the Cooling_Units so that every front, rear, outer, and end aisle and every Block_Aisle keeps its width without Cooling_Units and stays reachable from the Hall_Entrance (hall-view Requirement 1, criterion 9, and Requirement 11, criteria 8 and 19).
9. THE Navigation_Controller SHALL keep the camera out of each Cooling_Unit, as out of each Row footprint (hall-view Requirement 2, criterion 3).
10. THE Hall_Renderer SHALL blend each drawn surface with distance toward the clear color behind the hall, leaving between 45 and 90 percent of the surface's own color at 30 meters and at least 45 percent at 60 meters, and SHALL use the fog color as the clear color.
11. THE Hall_Renderer SHALL apply the fog of criterion 10 to the Status_LEDs, the Rack_Beacon light bands, and their glow at no more than half the strength that the fog has on other surfaces, and keep an On_Screen_Contrast of at least 3 between a Critical Rack_Beacon light band and the clear color at every distance within the Data_Hall.
12. WHILE the Overhead_View is active, THE Hall_Renderer SHALL leave out the ceiling and the Light_Fixtures.
13. THE Hall_Renderer SHALL keep the ceiling, the walls, the door, the aisle signs, the Light_Fixtures, and the Cooling_Units out of the sight lines of Requirement 2, criterion 13.
14. FOR ALL Layouts, no point of a Block_Aisle SHALL lie in a Cold_Aisle or a Hot_Aisle, and each aisle between two neighbouring Rows on one side of the cross aisle within one block SHALL be a Cold_Aisle where both Rows face the aisle with their front faces and a Hot_Aisle where both Rows face the aisle with their rear faces (partition property; hall-view Requirement 11, criterion 7; decisions item 60).

### Requirement 6: Light and Grounding

**User Story:** As an Operator, I want light sources that the eye can find, shadows where things meet, and a glow on the status lights, so that the hall looks lit and grounded rather than flat.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw a Light_Fixture along the centre line of every front, rear, outer, and cross aisle, and one Light_Fixture along the centre line of every Block_Aisle on each side of the cross aisle, at a height of at least 2.7 meters, in a neutral color whose CIELAB chroma is at most 4 (decisions item 60).
2. THE Hall_Renderer SHALL draw a pool of light on the floor below each Light_Fixture, with an On_Screen_Contrast of at least 1.25 between the floor below the Light_Fixture's centre line and the floor midway between two Light_Fixtures, and with the floor's relative luminance changing by at most 2 percent per centimeter.
3. THE Hall_Renderer SHALL darken the floor next to each Rack footprint and each Cooling_Unit as a contact shadow, from at most 70 percent of the surrounding floor's luminance at the footprint's edge to the full luminance at 0.3 meters from the edge.
4. THE Hall_Renderer SHALL darken a band of at least 3 millimeters along the top edge and the bottom edge of each Equipment face to at most 80 percent of the face's luminance, as the shadow between units.
5. THE Hall_Renderer SHALL draw a glow in the Health_State color around each lit Status_LED and each lit Rack_Beacon light band, reaching 1.5 times the size of the Status_LED or light band and at least 2 pixels beyond its edge, with the added luminance falling to 0 at the glow's edge.
6. WHILE a Critical Status_LED or Rack_Beacon is in the unlit half of its blink (hall-view Requirement 3, criterion 5), THE Hall_Renderer SHALL draw no glow around that Status_LED or Rack_Beacon.
7. THE Hall_Renderer SHALL add a sheen to the floor, so that the floor's relative luminance at a point on the mirror line between the camera and a Light_Fixture is at least 10 percent higher than at a point of the same tile off that line.
8. THE Hall_Renderer SHALL draw the lighting of this requirement without shadow maps and without drawing the Racks or the Equipment more than once per frame.
9. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL leave out the pools of light, the floor sheen, the contact shadows, the shadows between units, and the glow, and SHALL draw the Light_Fixtures as unlit strips.

### Requirement 7: Visual Hierarchy and Rear Fittings

**User Story:** As an Operator, I want the trays and masts to recede and the equipment and its health to stand out, and I want the rear of each Rack fitted like a real one, so that my eye goes to what matters.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw every part of the Cable_Trays and every Rack_Beacon mast with a relative luminance no higher than that of the front face of the darkest-tinted Rack_Frame of the Data_Hall.
2. THE Hall_Renderer SHALL draw every part of the Cable_Trays with an On_Screen_Contrast of at least 1.15 against the ceiling behind the Cable_Trays.
3. THE Hall_Renderer SHALL draw each Status_LED with an On_Screen_Contrast of at least 3 against the face around the Status_LED, in every Health_State and every Color_By_Mode.
4. THE Hall_Renderer SHALL draw no Decoration other than the Light_Fixtures with a relative luminance higher than that of the lightest Equipment face that the Hall_Renderer draws.
5. THE Hall_Renderer SHALL draw a vertical power strip and a vertical cable manager in the space between the rear posts and each side panel of each Rack, outside the width of the Equipment boxes.
6. THE Hall_Renderer SHALL draw the power strips and the cable managers with an On_Screen_Contrast of at most 1.3 against the rear face of the Rack_Frame, and without lights in a Health_State color.
7. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL leave out the power strips and the cable managers.

### Requirement 8: Cables That Read as Cables

**User Story:** As an Operator, I want many cables in a tray to look like a bundle, each cable to be one I can follow, and each cable to show its speed and tier, so that I can trace connections between equipment.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL give each Link, in each Cable_Tray along its route, a lane out of at least 30 positions across the tray and 3 layers within the tray's depth, chosen from the Link's key, and keep that lane along the whole length of that Cable_Tray.
2. THE Hall_Renderer SHALL route each Link from each of its Components along the Component's Equipment face to the nearer side of the Rack on that face, along the Rack's vertical cable manager in a lane chosen from the Link's key, and into the Cable_Tray above the Row, so that no Link runs across the face of another Equipment item (hall-view Requirement 10, criteria 7 and 8).
3. FOR ALL sets of Links, adding or removing one Link SHALL leave the route of every other Link unchanged (stability property).
4. FOR ALL Links, every point of the route SHALL lie in a Cable_Tray, in a vertical cable manager, on the run along the face between a Component and the cable manager, or on the run across the top cap from the top of the cable manager and the rise below the Cable_Tray from the top cap into the Cable_Tray (containment property).
5. THE Hall_Renderer SHALL vary the brightness of each Link's color by a factor between 0.85 and 1.15 chosen from the Link's key, keeping the hue, so that the color of each Link stays nearer, by CIEDE2000, to the color of its own Health_State than to the color of any other Health_State (decisions item 4).
6. WHILE the Reduced_Detail_Mode is inactive, THE Hall_Renderer SHALL shade each Link that is at least 3 pixels wide across its width, with the luminance at each edge between 55 and 80 percent of the luminance at its centre.
7. THE Rackwalk_Client SHALL provide the network-cable appearance with a width from the Network_Cable's `speedMbps`: 4 millimeters up to 1,000, 6 millimeters above 1,000 up to 10,000, 8 millimeters above 10,000 up to 25,000, 10 millimeters above 25,000, and 6 millimeters for a Network_Cable that reports no speed, never thinner than 1.5 pixels.
8. THE Rackwalk_Client SHALL provide the network-cable appearance with a tier cue on each Network_Cable that connects two Switch_Equipment items, which a Network_Cable between a Switch_Equipment item and Equipment of another Equipment_Kind does not have.
9. THE Rackwalk_Client SHALL provide the network-cable appearance so that, for each Health_State, for a dashed and a solid line (network-topology Requirement 10, criterion 7), and for each highlight, a Network_Cable with the tier cue is drawn differently from a Network_Cable without the tier cue, and the tier cue differs from every Health_State pattern, from the down dash, and from every highlight pattern.
10. THE Hall_Renderer SHALL draw each dash and each gap of a Link pattern at least 3 pixels long, lengthening the whole pattern in proportion where its length in meters would give less (decisions item 3).
11. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL draw each Link as a simple line along the route of criteria 1 and 2, with the brightness of criterion 5 and the pattern of its Health_State, and without the shading of criterion 6, the width of criterion 7, and the tier cue.

### Requirement 9: Text, Signs, Status Lights, and Fine Detail

**User Story:** As an Operator, I want labels, signs, status lights, and markers that stay readable and steady as I move, so that I can read the hall at every distance at which it shows me something.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL draw the text of the Hall_View and of the Overlay_Panels in a font that the Rackwalk build bundles under a licence that allows bundling, so that the text looks the same on every supported browser and operating system.
2. THE Hall_Renderer SHALL draw the Rack label of hall-view Requirement 1, criterion 2 on the front face and the rear face of the top cap, with the Short_Rack_Name in bold at an em height of at least 56 millimeters and the Rack_Kind's name below the Short_Rack_Name at an em height of at least 32 millimeters (decisions item 1).
3. FOR ALL Rack identifiers that the Layout_Mapper gives to Rows and Racks at positions up to 999, the Short_Rack_Name SHALL fit within the top cap at an em height of 56 millimeters (invariant).
4. THE Hall_Renderer SHALL draw each Row sign with the Row's Zone_Label as its large line, at an em height of at least 150 millimeters on one line or at the em heights of Requirement 41, criteria 2 and 3 on two lines, and the Short_Row_Name below it as its small line at an em height of at least 80 millimeters, on a sign plate at least 1.0 meter wide (decisions items 2 and 92).
5. THE Hall_Renderer SHALL draw each text label of the Hall_View at full opacity where its em height on screen is at least 7 pixels, fade the label to transparent as the em height falls from 7 to 4 pixels, and leave the label out where the em height is under 4 pixels (decisions item 3).
6. THE Hall_Renderer SHALL draw each Status_LED and each VM_Marker at least 2 pixels wide and 2 pixels tall at every distance at which the Hall_Renderer draws the Status_LED or the VM_Marker (hall-view Requirement 1, criterion 6).
7. THE Hall_Renderer SHALL draw the Health_State icon beside each Status_LED at least 6 pixels tall wherever the Equipment item is at least 6 pixels tall on screen, as tall as the Equipment item where the Equipment item is 4 to 6 pixels tall, and leave the icon out where the Equipment item is under 4 pixels tall on screen (decisions item 3).
8. THE Hall_Renderer SHALL draw the Health_State icon of each Rack_Beacon at least 10 pixels tall at every distance at which the Hall_Renderer draws the Rack_Beacon.
9. THE Hall_Renderer SHALL draw each face pattern, including the bevels, the hatch bands, the dot grids, the port rows, the vent slots, the drive bays, and the floor tile joints, from the pattern's coverage of each pixel, so that a pattern whose features are narrower than a pixel shows as the pattern's average color.
10. WHEN the camera moves between two frames by less than the width of one pixel at the distance of a label, a face pattern, a Link pattern, or a floor tile joint, THE Hall_Renderer SHALL change the On_Screen_Color of each pixel of that item by at most 10 percent of the difference in relative luminance between the item's two colors (steadiness).
11. THE Hall_Renderer SHALL draw every label of the Hall_View with an On_Screen_Contrast of at least 4.5 against the surface behind the label.

### Requirement 10: Deliberate Interaction, Arrival, and Clear States

**User Story:** As an Operator, I want hover, keyboard focus, and selection to show on the unit, camera moves that ease, an arrival that tells me where I am and how to move, and clear start, loading, empty, and error states, so that the hall feels deliberate from the first minute.

#### Acceptance Criteria

1. WHEN the pointer moves onto an Equipment item, a Component, or a Link that the Hall_Renderer draws, THE Hall_Renderer SHALL draw the Hover_Outline on that Hall_Item in the next frame, except on an Equipment item to which Requirement 43, criterion 2 gives another outline, in addition to the tooltip of hall-view Requirement 3, criteria 11, 20, and 21 (decisions item 92).
2. WHILE an Equipment face, a Component, or a Link has keyboard focus in the Hall_View and Keyboard_Focus_Visible holds, THE Hall_Renderer SHALL draw the Focus_Outline on that face, Component, or Link, except on an Equipment item to which Requirement 43, criterion 2 gives another outline (decisions item 92).
3. THE Hall_Renderer SHALL draw the Hover_Outline, the Focus_Outline, and the Selected_Item highlight with an On_Screen_Contrast of at least 3 against the face and the Rack_Frame around each outline.
4. THE Hall_Renderer SHALL draw the Hover_Outline, the Focus_Outline, the Selected_Item highlight, the See_Through_Outline, the Change_Pulse, and each Association_Highlight with shapes, patterns, or outline widths that Users can tell apart without color perception (hall-view Requirement 5, criterion 5).
5. WHILE the Overhead_View is inactive, WHEN the Navigation_Controller makes an animated camera move, THE Navigation_Controller SHALL move the camera along a path that lies in the Walkable_Area, easing in at the start and out at the end, over 0.4 seconds plus 1 second for each 15 meters of the path, at most 1 second.
6. WHEN the User opens a Data_Hall from the Hall_Selector, THE Hall_Renderer SHALL play the Arrival_Transition, in which the door opens and the camera moves from behind the door to the Hall_Entrance within 1.5 seconds (decisions item 8).
7. WHILE the Arrival_Transition plays, WHEN the User presses a movement key (hall-view Requirement 2, criterion 1), a turn key (hall-view Requirement 2, criterion 13), or a look key (hall-view design choice 13), or starts Pointer_Look_Mode, THE Navigation_Controller SHALL end the Arrival_Transition with the camera at the Hall_Entrance and apply the input.
8. WHERE reduced motion is requested, THE Hall_Renderer SHALL open each Data_Hall without the Arrival_Transition, with the camera at the Hall_Entrance.
9. WHEN the camera reaches the Hall_Entrance of a newly opened Data_Hall, THE Rackwalk_Client SHALL show the Arrival_Card with the Region name, the Cloud_Connection name, the count of Rows, the count of Equipment items, and the keys that walk, turn, and look, until the User first moves the camera or for 10 seconds, and announce the Region name and the counts through the Screen_Reader_Live_Region.
10. WHILE no Data_Hall is open, THE Rackwalk_Client SHALL show the Start_View in the Hall_View area: Rackwalk's name, the count of Data_Halls of each Cloud_Connection or the statement that the Data_Hall list is loading, a control that opens the Hall_Selector, and a drawn backdrop of an empty hall in place of an empty canvas.
11. WHILE the Layout and state of the chosen Data_Hall load, THE Rackwalk_Client SHALL show in the Hall_View area the Data_Hall's Region name, the stage of loading (waiting for the Rackwalk_Backend, receiving with the megabytes received so far, or building the hall), and the seconds elapsed, updated at least twice per second.
12. IF the Layout and state of the chosen Data_Hall fail to load, THEN THE Rackwalk_Client SHALL show in the Hall_View area a message that names the Data_Hall and the failure, with a control that loads the Data_Hall again and a control that opens the Hall_Selector.
13. IF an opened Data_Hall holds no Rack, THEN THE Rackwalk_Client SHALL show in the Hall_View a message stating that the Data_Hall holds no Equipment yet, with a control that opens the Hall_Selector.
14. WHILE a Data_Hall is open, THE Rackwalk_Client SHALL show the Position_Readout with the Region name, the block in which the camera stands, named by the name of its Availability_Zone for a Zone_Block and by the statement of hall-view Requirement 1, criterion 3 for the Regional_Block, and the place where the camera stands (the Short_Row_Names of the Rows beside the camera, each with the Zone_Label of its Row beside it (Requirement 41, criterion 6), and whether the camera stands in a Cold_Aisle, a Hot_Aisle, an outer aisle, an end aisle, the cross aisle, or a Block_Aisle), updated within 250 milliseconds of each camera move.
15. WHEN the User presses the key that the Keyboard_Help lists for the position, THE Rackwalk_Client SHALL announce the Position_Readout through the Screen_Reader_Live_Region.
16. WHILE the User has not moved the camera in the Session, THE Rackwalk_Client SHALL show over the Hall_View one line with the keys that walk, turn, and look and the key that opens the Keyboard_Help, with a control that dismisses the line.
17. WHEN the User presses the question mark key while the Hall_View has keyboard focus, THE Rackwalk_Client SHALL open the Keyboard_Help and move keyboard focus to the Keyboard_Help.
18. WHERE reduced motion is requested, THE Rackwalk_Client SHALL show the backdrop of the Start_View without motion.
19. WHILE the camera's floor point lies in a Block_Aisle, including the part of the cross aisle that crosses the Block_Aisle, THE Rackwalk_Client SHALL name in the Position_Readout, in place of the one block of criterion 14, the Block_Aisle and the two blocks between which the Block_Aisle lies, the block nearer the Hall_Entrance first, each named as criterion 14 names a block, and, where the camera stands in the part of the cross aisle that crosses the Block_Aisle, also the cross aisle (decisions item 57).
20. WHILE the camera's floor point lies outside every Block_Aisle, THE Rackwalk_Client SHALL take as the block of criterion 14 the block of the Row nearest to the camera's floor point measured along the hall (decisions item 57).

### Requirement 11: Overlay Hierarchy and Readable Notifications

**User Story:** As an Operator, I want what I use every minute to stay in view, the rest to fold away, and notifications I can read at a glance, so that the overlays help me instead of covering the hall.

#### Acceptance Criteria

1. WHILE a Data_Hall is open, THE Rackwalk_Client SHALL keep in view over the Hall_View the Position_Readout, the banners of hall-view Requirements 6 and 7, the search field, the Health_Summary counts, the Next_Issue_Control, the Clear_Selection_Control, the Overview_Map, and the newest notification of the Notification_Center.
2. WHILE a Data_Hall is open, THE Rackwalk_Client SHALL fold the Hall_Selector, the View_Layer_Control, the Legend, the Filter, the Settings_Panel, the Keyboard_Help, the panel of the User's account and Cloud_Identities (access-and-audit), the list of the User's Operations (vm-operations), and the panels of administration into one control each, and show each folded panel when the User activates the panel's control.
3. WHEN a Hall_Item becomes the Selected_Item or a Group_Entity becomes the Selected_Group_Entity, THE Rackwalk_Client SHALL show the Association_Panel.
4. WHEN the Selected_Item and the Selected_Group_Entity are cleared, THE Rackwalk_Client SHALL fold the Association_Panel.
5. WHILE a Data_Hall is open in a viewport of 1366×768 or 1920×1080 CSS pixels with no folded control open and nothing selected, THE Rackwalk_Client SHALL show the controls of criterion 1 entirely inside the viewport without scrolling, and cover at most 25 percent of a 1366×768 viewport or 20 percent of a 1920×1080 viewport with Overlay_Panels.
6. THE Rackwalk_Client SHALL give each open Overlay_Panel that is taller than the space left to the Overlay_Panel a scroll area of its own, so that the controls of criterion 1 stay in view.
7. WHEN the User opens the panels of administration, THE Rackwalk_Client SHALL show the panels of administration in one Overlay_Panel over the Hall_View, apart from the controls of criterion 1, with a close control that Escape also activates.
8. THE Rackwalk_Client SHALL show in each per-item Critical notification the Health_State badge, the kind and name of the entity, the Zone_Label of the Equipment item's Row beside the Short_Row_Name (Requirement 41, criterion 6), the Short_Rack_Name, and the Rack_Slot of the Equipment item, the plain reason of criterion 10, and the time since the notification arrived, with the entity name cut with an ellipsis where it would take more than one line.
9. THE Rackwalk_Client SHALL show the Health_Rule identifier and the input Health_Signal values of a notification's recorded reason in the details of the notification, which the User opens from the notification.
10. THE Rackwalk_Client SHALL show as the plain reason of a notification the summary that the Health_Rule declares, or, for a Health_Rule without a summary, each input Health_Signal value written as "<signal> is <value>" (decisions item 14).
11. WHEN a State_Sync update adds a Critical notification (hall-view Requirement 3, criteria 12 and 13), THE Rackwalk_Client SHALL show the notification as a toast at the top of the Hall_View for 8 seconds without moving keyboard focus, with at most 3 toasts at a time, the newest first, and a Go_To_Control on the toast of a per-item notification.
12. WHERE reduced motion is requested, THE Rackwalk_Client SHALL show and remove the toasts without sliding or fading.
13. THE Rackwalk_Client SHALL show on the control of the Notification_Center the count of notifications that arrived since the User last opened the Notification_Center.
14. THE Rackwalk_Backend SHALL accept for each default Health_Rule of an Extension_Declaration and for each configured Health_Rule of the Backend_Configuration an optional summary of 1 to 80 characters, and abort startup on a summary outside that length (decisions item 14).
15. WHEN a Rackwalk_Client requests the Data_Hall list, THE Rackwalk_Backend SHALL return, with the public parts of each Extension_Declaration, the summary of each default Health_Rule and of each configured Health_Rule that has one (hall-model Requirement 8, criterion 23; decisions item 14).
16. THE Compute_Extension SHALL declare a summary for each of its default Health_Rules.
17. THE Network_Extension SHALL declare a summary for each of its default Health_Rules.
18. THE Generic_Extension SHALL declare a summary for each of its default Health_Rules.
19. THE Rackwalk_Client SHALL order the Overlay_Panels for the Focus_Switch_Key and Tab with the controls of criterion 1 first, then the Association_Panel and the entity details, then the folded controls of criterion 2 (hall-view Requirement 9, criteria 7 and 8).
20. THE Rackwalk_Client SHALL draw all text that this spec adds over the Hall_View, including the toasts, the Position_Readout, the Arrival_Card, the Start_View, the Off_Screen_Cues, the Legend, and the Settings_Panel, in styles of `OVERLAY_TEXT_STYLES` (`overlays/palette.ts`) on opaque backgrounds, so that each style keeps a contrast ratio of at least 4.5:1 (hall-view Requirement 9, criterion 6).

### Requirement 12: Legend

**User Story:** As an Operator, I want one place that explains every color, shape, pattern, and marker in the hall, built from what is actually drawn, so that I can learn the hall's language and trust that the explanation is current.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL show the Legend as an Overlay_Panel that the User opens from its control or with the key that the Keyboard_Help lists for the Legend.
2. THE Legend SHALL list each Health_State with its color, its icon shape, and its Link pattern; the down dash; each face marker and the plain unit; each state cue symbol with its field value and Component_Kind; each Power_Indicator symbol; each Rack_Look with its Overview_Map cell; the Cold_Aisle and Hot_Aisle cues; the Block_Mark and the Block_Tint of each block of the current Data_Hall with the block's name (Requirement 28); each highlight style, including the Selected_Item highlight, the Hover_Outline, the Focus_Outline, the See_Through_Outline, the Change_Pulse, each Association_Kind and Link_Kind highlight, and the Health_Summary highlight; the Network_Cable widths and the tier cue; and the palette and the Quantity_Gauges of the active Color_By_Mode.
3. THE Legend SHALL list only the kinds of the enabled Extensions that the Data_Hall list names and the plain fallbacks that the current declarations use.
4. THE Legend SHALL draw each sample from the same table entry from which the Hall_Renderer draws the cue: the appearance registry, the Health_State icon table, the Link pattern table, the state cue table, the Power_Indicator table, the highlight style table, the Color_By_Mode palettes, and the Block_Tints.
5. FOR ALL appearance registries and declarations, the entries of the Legend SHALL equal the cues that the Hall_Renderer can draw for those declarations, one entry for each cue (model-based property).
6. THE Legend SHALL give each sample a text name, so that no entry relies on color alone.

### Requirement 13: Finding What Is Out of View

**User Story:** As an Operator, I want cues at the edge of the view, a guide on the floor, and outlines through the Racks toward what I selected or what is Critical, so that I can find items that are out of sight.

#### Acceptance Criteria

1. WHILE a Selected_Item exists and no part of the Selected_Item lies inside the camera's field of view, THE Hall_Renderer SHALL show an Off_Screen_Cue at the edge of the Hall_View in the direction of the Selected_Item, with the Selected_Item's name and its distance in meters.
2. WHILE Associated_Items of the Selected_Item or members of the Selected_Group_Entity lie outside the camera's field of view, THE Hall_Renderer SHALL show one Off_Screen_Cue for each direction sector of 45 degrees that holds such items, with the count of those items.
3. WHILE Critical Equipment items of the current Data_Hall lie outside the camera's field of view, THE Hall_Renderer SHALL show one Off_Screen_Cue for each direction sector of 45 degrees that holds such Equipment items, with their count, in a style that differs from the cues of criteria 1 and 2 without color perception.
4. THE Hall_Renderer SHALL show at most 9 Off_Screen_Cues at a time and keep each Off_Screen_Cue clear of the controls of the Overlay_Panels.
5. WHEN the User activates an Off_Screen_Cue, THE Navigation_Controller SHALL move the camera to face the nearest item of that cue as the Go_To_Control does (hall-view Requirement 5, criterion 9).
6. FOR ALL Data_Halls, camera poses, and selections, the items that criteria 1 to 3 give a cue SHALL be exactly the items of those criteria that lie outside the camera's field of view (model-based property).
7. WHILE a Selected_Item exists and the camera is more than 3 meters from the pose that faces the Selected_Item's panel, THE Hall_Renderer SHALL draw the Floor_Guide from the camera's floor position to that pose, updated within 250 milliseconds of each camera move.
8. FOR ALL Data_Halls, camera positions, and Selected_Items, every point of the Floor_Guide SHALL lie in the Walkable_Area, and the length of the Floor_Guide SHALL be within 0.1 meters of the shortest path in the Walkable_Area between its ends (model-based property).
9. THE Hall_Renderer SHALL draw the See_Through_Outline on the parts of the Selected_Item, of each Associated_Item, and of each member of the Selected_Group_Entity that lie inside the camera's field of view and are hidden behind other parts of the Data_Hall, where, for an Equipment item, those parts are the parts of the highlight on its Camera_Side_Face and the parts of the item's own Rack hide nothing (Requirement 42, criteria 3 and 4; decisions items 7 and 92).
10. THE Hall_Renderer SHALL draw the See_Through_Outline of a Hall_Item in a style that differs without color perception from the highlight of the same Hall_Item where the Hall_Item is in view, with an On_Screen_Contrast of at least 3 against the surface that hides the Hall_Item.
11. WHERE reduced motion is requested, THE Hall_Renderer SHALL draw the Off_Screen_Cues and the Floor_Guide without animation.

### Requirement 14: Filter and Isolate

**User Story:** As an Operator, I want to dim everything except what matches a filter, so that I can isolate the equipment I care about in a busy hall.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL offer the Filter with groups for Equipment_Kind, Health_State, Power_State, Availability_Zone, provider type of Generic_Resources, and tags of Generic_Resources, Hosts, and VMs, in which an Equipment item matches when the Equipment item matches at least one chosen value of every group that has a chosen value.
2. WHILE a Filter is active, THE Hall_Renderer SHALL draw each Equipment item that the Filter does not match, the Status_LEDs and the Components of that Equipment item, and each Link whose two Components both belong to such Equipment items, as Dimmed_Items, with at most 35 percent of their usual On_Screen_Contrast against the Rack_Frame, measured as the contrast ratio less 1, and with their hue kept on the front and rear faces, and draw every matching Equipment item unchanged.
3. WHILE a Filter is active, THE Hall_Renderer SHALL draw the Rack_Beacon of each Rack that holds no matching Equipment item as a Dimmed_Item.
4. FOR ALL Inventories and Filters, the set of Equipment items drawn as Dimmed_Items SHALL equal the set of Equipment items of the current Data_Hall that the Filter does not match (model-based property).
5. THE Rackwalk_Client SHALL keep Dimmed_Items selectable by pointer, by keyboard, and from search results, and SHALL keep the order of Tab (hall-view Requirement 9, criterion 2) and of the Next_Issue_Control (hall-view Requirement 2, criterion 8) independent of the Filter (decisions item 21).
6. WHILE a Filter is active, THE Rackwalk_Client SHALL show beside the Health_Summary that a Filter is active, the count of matching Equipment items, and a control that clears the Filter.
7. WHILE a Filter is active, THE Hall_Renderer SHALL mark on the Overview_Map each Rack that holds a matching Equipment item, with a pattern that differs from the marks of hall-view Requirement 5, criterion 17.
8. WHEN a State_Sync update changes a value that the active Filter reads, THE Hall_Renderer SHALL apply the Filter to the changed Equipment items at that State_Sync update.
9. WHEN the User opens another Data_Hall, THE Rackwalk_Client SHALL clear the Filter.

### Requirement 15: More Ways to Move

**User Story:** As an Operator, I want a view from above, a zoom for distant labels, a run key, a click on the floor to walk there, and a way back to where I was, so that I can cover a large hall quickly.

#### Acceptance Criteria

1. WHILE the Overhead_View is inactive, WHEN the User presses the key that the Keyboard_Help lists for the Overhead_View or activates its control, THE Navigation_Controller SHALL raise the camera into the Overhead_View, 12 meters above the floor and pitched down by 60 degrees, looking toward the floor point that the camera faced.
2. WHILE the Overhead_View is active, WHEN the User presses the key of the Overhead_View or activates its control, THE Navigation_Controller SHALL leave the Overhead_View.
3. WHILE the Overhead_View is active, THE Navigation_Controller SHALL move the camera parallel to the floor with the movement keys at 4 times the walking speed, turn the camera with the turn keys (hall-view Requirement 2, criterion 13), change the camera's height between 6 and 30 meters with the look keys (hall-view design choice 13), and keep the camera's floor position within the walls of the Data_Hall (decisions item 5).
4. WHEN the User leaves the Overhead_View, THE Navigation_Controller SHALL place the camera at eye height, level, at the point of the Walkable_Area nearest to the floor point below the centre of the view, with the heading kept.
5. WHILE the Overhead_View is active, THE Rackwalk_Client SHALL keep pointer selection, tooltips, and the Association_Panel working, and put no Front_Panel or Rear_Panel in Interactive_Mode.
6. WHILE the User holds the zoom key that the Keyboard_Help lists, THE Hall_Renderer SHALL narrow the vertical field of view to one third of the field of view of the Rackwalk_Settings, and return to that field of view when the User releases the key.
7. WHEN the User scrolls vertically over the Hall_View without holding the Control key, THE Hall_Renderer SHALL narrow or widen the vertical field of view by one step of 10 percent for each 100 pixels of vertical scroll, with lines and pages converted to pixels as hall-view design choice 12 converts them, between one third of the field of view of the Rackwalk_Settings and that field of view.
8. THE Hall_Renderer SHALL apply the zoomed field of view to the draw set, to picking, and to the sizes in pixels of Requirement 9.
9. WHILE the User holds Shift together with a movement key, THE Navigation_Controller SHALL move the camera at 3 times the walking speed, at most 8 meters per second (decisions item 9).
10. WHEN the User clicks the primary pointer button on a floor point to which Requirement 45, criteria 2 and 3 let a click walk, THE Navigation_Controller SHALL move the camera along the shortest path in the Walkable_Area that keeps the Camera_Body to the end pose of Requirement 45, criteria 5 and 6 (decisions item 92).
11. WHEN the Navigation_Controller moves the camera for a Go_To_Control, a search result, the Next_Issue_Control, an Off_Screen_Cue, the Rear_Panel control of the details, the Overview_Map, a click on the floor, the Overhead_View, or a View_Link, THE Navigation_Controller SHALL add the pose from before the move to the Viewpoint_History, which keeps the 20 most recent poses.
12. WHEN the User presses the Back key that the Keyboard_Help lists or activates the Back control, THE Navigation_Controller SHALL move the camera to the most recent pose of the Viewpoint_History and remove that pose from the Viewpoint_History.
13. WHERE reduced motion is requested, THE Navigation_Controller SHALL make each camera move of this requirement at once.
14. WHERE reduced motion is requested, THE Hall_Renderer SHALL change the field of view of criteria 6 and 7 in steps without animation.
15. THE Rackwalk_Client SHALL list in the Keyboard_Help each key that this spec adds, as the keyboard forms of the commands of this requirement, with the Overview_Map's keyboard cursor as the keyboard form of criterion 10 (hall-view Requirement 2, criterion 5, and Requirement 9, criterion 9).
16. FOR ALL key bindings of the key map, no two commands SHALL match the same key event, except the escape command and the Clear_Selection_Control on Escape (property).

### Requirement 16: Change Feedback

**User Story:** As an Operator, I want a short pulse on each item whose health or power changed, so that I notice changes in the part of the hall that I am looking at.

#### Acceptance Criteria

1. WHEN a State_Sync update changes the Health_State of an Equipment item or the Power_State of a VM in the current Data_Hall, THE Hall_Renderer SHALL draw the Change_Pulse on that Equipment item's faces once: an outline that grows from the face's edge and fades out over 1.5 seconds.
2. THE Hall_Renderer SHALL draw the Change_Pulse in white or grey only, in no Health_State color.
3. WHERE reduced motion is requested, THE Hall_Renderer SHALL draw, in place of the Change_Pulse, a static outline in the style of the Change_Pulse on the Equipment item's faces for 3 seconds.
4. IF a State_Sync update changes the Health_State or the Power_State of more than 200 Equipment items in the current Data_Hall, THEN THE Hall_Renderer SHALL draw the Change_Pulse on the 200 of those Equipment items nearest the camera that the camera's view can show, and mark on the Overview_Map for 3 seconds each Rack that holds one of the changed Equipment items.
5. THE Hall_Renderer SHALL draw no Change_Pulse for the Layout and state that the Rackwalk_Client loads when the User opens a Data_Hall or when the Rackwalk_Client reconnects (hall-view Requirement 6, criterion 7).
6. WHEN a State_Sync update changes a count of the Health_Summary, THE Rackwalk_Client SHALL mark the changed count for 3 seconds with a mark that does not rely on color alone.
7. THE Hall_Renderer SHALL show every change of a State_Sync update within the bound of hall-view Requirement 8, criterion 3, whether or not the change gets a Change_Pulse.

### Requirement 17: Settings Panel and New Settings

**User Story:** As a User, I want one panel for the settings that exist and a few more for looking and listening, stored with my account, so that the hall works the way I like in every browser.

#### Acceptance Criteria

1. THE Settings_Panel SHALL offer a control, showing the current value, for each of the walking speed, the Component_Draw_Distance, the reduced-motion preference, the Focus_Switch_Key, the Reduced_Detail_Mode, the look sensitivity, the inverted look, the field of view, the sound, and the Color_By_Mode.
2. WHEN the User changes a setting in the Settings_Panel, THE Rackwalk_Client SHALL apply the change by the next frame and store the change in the Rackwalk_Settings (access-and-audit Requirement 1, criterion 16).
3. THE Settings_Panel SHALL offer the walking speed from 0.5 to 5 meters per second in steps of 0.1, the Component_Draw_Distance from 2 to 40 meters in steps of 1, the look sensitivity from 0.25 to 4 in steps of 0.25, and the field of view from 45 to 75 degrees in steps of 1.
4. WHEN the User chooses to change the Focus_Switch_Key, THE Settings_Panel SHALL take the next key that the User presses as the Focus_Switch_Key, except Tab, Shift, Control, Alt, and Meta, which the Settings_Panel refuses, and Escape, which cancels the change.
5. IF the key that the User chooses as the Focus_Switch_Key is the key of another Hall_View command, THEN THE Settings_Panel SHALL state which command the key will no longer start and ask the User to confirm the choice.
6. THE Settings_Panel SHALL offer a control that sets every Rackwalk_Setting to its default.
7. THE Rackwalk_Settings SHALL hold the look sensitivity (from 0.25 to 4, default 1), the inverted look (default off), the vertical field of view in degrees (from 45 to 75, default 60), the sound (default off), and the Color_By_Mode (one of the modes of Requirement 4, criteria 4 and 5, default None).
8. THE Navigation_Controller SHALL multiply the camera turn per pixel of Pointer_Look_Mode (hall-view Requirement 2, criterion 2) and of the sideways scroll (hall-view Requirement 2, criterion 14) by the look sensitivity.
9. WHILE the inverted look is on, THE Navigation_Controller SHALL tilt the camera down when the User moves the pointer up in Pointer_Look_Mode and up when the User moves the pointer down (decisions item 10).
10. THE Hall_Renderer SHALL draw the Hall_View with the vertical field of view of the Rackwalk_Settings, narrowed by the zoom of Requirement 15, criteria 6 and 7.
11. WHEN the Rackwalk_Backend receives a `PUT /api/settings`, THE Rackwalk_Backend SHALL reject a body that holds an unknown key or a value outside the ranges of criterion 7 and of hall-view design choice 27, and fill each field of criterion 7 that the body leaves out from the User's stored Rackwalk_Settings, or from the default where none are stored.
12. WHEN the Rackwalk_Backend reads stored Rackwalk_Settings that were written before the fields of criterion 7 existed, THE Rackwalk_Backend SHALL provide each of those fields at its default and every other field as stored, and store the settings in the new shape at the User's next change.
13. FOR ALL Rackwalk_Settings within their ranges, storing the settings and reading the settings back SHALL give equal settings (round-trip property).
14. FOR ALL stored Rackwalk_Settings of the earlier shape within their ranges, reading those settings SHALL give the stored value of every earlier field and the default of every field of criterion 7 (migration property).

### Requirement 18: Shareable View Links

**User Story:** As an Operator, I want to share a link that opens the same Data_Hall, item, and viewpoint, so that a colleague sees what I see.

#### Acceptance Criteria

1. WHILE a Data_Hall is open in the Hall_View, THE Rackwalk_Client SHALL keep in the query of the page address the View_Link parameters: the Data_Hall identifier, the camera pose with the position in centimeters and the heading and the pitch in tenths of a degree, and the key of the Selected_Item or the Selected_Group_Entity where one is selected, replacing the current history entry at most once every 500 milliseconds.
2. THE Rackwalk_Client SHALL keep every other parameter of the page address's query, including `bench`, unchanged.
3. THE Rackwalk_Client SHALL offer a Copy link control that copies the page address with the View_Link parameters and announces through the Screen_Reader_Live_Region that the link was copied.
4. WHEN the Rackwalk_Client starts with View_Link parameters in the page address, THE Rackwalk_Client SHALL open the named Data_Hall without the Arrival_Transition, place the camera at the named pose, clamped into the Walkable_Area, and select the named Hall_Item or Group_Entity.
5. IF the Data_Hall list holds no Data_Hall with the identifier of a View_Link, THEN THE Rackwalk_Client SHALL open the Hall_Selector and show a message that the linked Data_Hall is no longer available, naming the identifier.
6. IF the linked Data_Hall holds no Hall_Item or Group_Entity with the key of a View_Link, THEN THE Rackwalk_Client SHALL open the Data_Hall at the linked pose and show a message that the linked item no longer exists.
7. IF a View_Link parameter is malformed, THEN THE Rackwalk_Client SHALL ignore that parameter, apply the other parameters, and show a message that names the ignored parameter.
8. THE Rackwalk_Client SHALL keep the path and the query of each View_Link at most 2,048 characters long, the longest return path that `GET /auth/sign-in?returnTo=` keeps, and leave out the selection key where the View_Link would be longer.
9. THE Rackwalk_Client SHALL carry the View_Link parameters in the query only and never in the fragment, so that the sign-in of access-and-audit Requirement 1 returns the User to the linked view.
10. FOR ALL Data_Halls, poses in the Walkable_Area, and selections, writing a View_Link and reading the View_Link back SHALL give the same Data_Hall and selection and a pose within 1 centimeter and 0.1 degree (round-trip property).
11. THE Rackwalk_Client SHALL treat each View_Link parameter as data, look up its keys in the displayed state only, and write no parameter into the page as markup.

### Requirement 19: Copy Identifier and Open at the Provider

**User Story:** As an Operator, I want to copy an item's identifier and to open the same resource in the AWS console or the Azure portal, so that I can act on what I found in Rackwalk.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL show in the details of each entity and each Component a control that copies the identifier that the details show to the clipboard.
2. WHEN the identifier is copied, THE Rackwalk_Client SHALL announce that the identifier was copied through the Screen_Reader_Live_Region and show the same statement beside the control for 2 seconds.
3. IF the browser refuses access to the clipboard, THEN THE Rackwalk_Client SHALL select the identifier's text in the details, so that the User can copy the text with the keyboard, and state that the text is selected.
4. WHERE the Provider_Support of the Production_Adapter of an item's Cloud_Connection builds a Console_Link for the item's kind, THE Rackwalk_Client SHALL show in the item's details a control labeled "Open in the AWS console" or "Open in the Azure portal" that opens the Console_Link.
5. WHEN a Rackwalk_Client requests the Console_Link of an entity or a Component within a Session, THE Rackwalk_Backend SHALL return the address that the Provider_Support builds from the item's identifier, Region, and kind, without a request to the provider, or the statement that the item has no Console_Link.
6. THE Rackwalk_Backend SHALL return only a Console_Link whose scheme is `https`, that holds no user name, password, or port, and whose host is `console.aws.amazon.com` or a host of the form `<Region>.console.aws.amazon.com` for the AWS Production_Adapter, or `portal.azure.com` for the Azure Production_Adapter, and SHALL record for Administrators each address that a Provider_Support built outside these rules.
7. THE Compute_Extension SHALL build, in its Provider_Supports for AWS and for Azure, a Console_Link for each VM.
8. THE Generic_Extension SHALL build, in its Provider_Support for Azure, a Console_Link for each Generic_Resource.
9. THE Network_Extension SHALL build, in its Provider_Supports for AWS and for Azure, a Console_Link for each Virtual_Interface.
10. THE Simulated_Adapter SHALL build no Console_Link.
11. WHEN the User activates the control of criterion 4, THE Rackwalk_Client SHALL check the address against the rules of criterion 6 again and open the address in a new browsing context without access to the opener and without a referrer.
12. FOR ALL strings that a Provider_Support returns as an address, the Rackwalk_Backend SHALL return either an address that meets criterion 6 or no Console_Link (property).

### Requirement 20: Presentation Aids

**User Story:** As a presenter, I want to hide the overlays, go full screen, save a picture, and start a guided walk, so that a demo of Rackwalk looks good and runs itself.

#### Acceptance Criteria

1. WHEN the User presses the key that the Keyboard_Help lists for hiding the panels or activates its control, THE Rackwalk_Client SHALL hide every Overlay_Panel except the Disconnected_Banner, the Unavailable_Banner, the Stale_Indicator, and the Confirmation_Dialog, and show for 3 seconds which key shows the panels again.
2. WHEN the User presses that key again, or presses the Focus_Switch_Key while the Overlay_Panels are hidden, THE Rackwalk_Client SHALL show the Overlay_Panels again, and, for the Focus_Switch_Key, move keyboard focus to the Overlay_Panels (hall-view Requirement 9, criterion 10).
3. WHEN the User presses the key that the Keyboard_Help lists for full screen or activates its control, THE Rackwalk_Client SHALL show the page, with the Overlay_Panels, in full screen, and leave full screen when the User presses that key again or the browser's own key for leaving full screen.
4. WHEN the User presses the key that the Keyboard_Help lists for a picture or activates its control, THE Rackwalk_Client SHALL save the current frame of the Hall_View, without the Overlay_Panels, as a PNG file at the resolution of the drawing buffer, named after the Data_Hall's Region and the time, within 1 second.
5. WHEN the User starts the Guided_Walk from its control or with the key that the Keyboard_Help lists, THE Navigation_Controller SHALL walk the camera along the Benchmark_Walk path of the current Data_Hall (`bench/benchmark-walk.ts`) at the walking speed, repeating the loop.
6. WHILE the Guided_Walk runs, THE Rackwalk_Client SHALL show for each leg of the walk a caption that names the kind of aisle, the block as the Position_Readout names it (Requirement 10, criteria 14, 19, and 20), the Row, and what the leg shows, and announce each caption through the Screen_Reader_Live_Region.
7. WHEN the User presses any key, moves the pointer over the Hall_View, or clicks during the Guided_Walk, THE Navigation_Controller SHALL stop the Guided_Walk with the camera where the camera is.
8. WHERE reduced motion is requested, THE Navigation_Controller SHALL run the Guided_Walk as a sequence of instant moves to the start of each leg, one every 6 seconds, with the same captions.

### Requirement 21: Drawing Only When Needed

**User Story:** As an Operator on a laptop, I want the hall to draw only when something changes, so that an idle view saves battery and the low-frame-rate offer still means what it says.

#### Acceptance Criteria

1. WHILE the camera pose, the displayed state, the highlights, the hover and the keyboard focus, the drawing settings, the canvas size, and every animation stay unchanged, and no Critical Status_LED or Rack_Beacon of the current Data_Hall blinks, THE Hall_Renderer SHALL draw no frame.
2. WHEN one of the inputs of criterion 1 changes, THE Hall_Renderer SHALL draw a frame at the next display refresh.
3. WHILE a Critical Status_LED or Rack_Beacon of the current Data_Hall blinks, THE Hall_Renderer SHALL draw a frame at each change of the blink phase, so that the blink of hall-view Requirement 3, criterion 5 keeps its rate of 1 blink per second.
4. WHILE the camera moves, or an animated camera move, the Arrival_Transition, the Guided_Walk, a Change_Pulse, or a change of the zoom runs, THE Hall_Renderer SHALL draw a frame at every display refresh.
5. THE Hall_Renderer SHALL count toward the low-frame-rate offer of hall-view Requirement 8, criterion 4 only the seconds in which a frame was wanted at every display refresh, and no second in which the Hall_Renderer drew no frame because nothing changed (decisions item 6).
6. FOR ALL sequences of frame requests and drawn frames, an idle view SHALL never trigger the low-frame-rate offer, and ten consecutive seconds of continuous drawing under 20 frames per second SHALL trigger the offer as before (property).

### Requirement 22: Sound

**User Story:** As a presenter, I want an optional hall ambience and a chime for new Critical notifications, off unless I turn them on, so that a demo can be heard and a quiet office stays quiet.

#### Acceptance Criteria

1. WHILE the sound of the Rackwalk_Settings is off, which is the default, THE Rackwalk_Client SHALL play no sound.
2. THE Rackwalk_Client SHALL offer a sound control beside the Position_Readout and in the Settings_Panel, and list in the Keyboard_Help the key that turns the sound on and off.
3. WHEN the User turns the sound on or off, THE Rackwalk_Client SHALL store the choice in the Rackwalk_Settings, so that later Sessions of the User start with the same choice (decisions item 30).
4. WHILE the sound is on, a Data_Hall is open in the Hall_View, and the page is visible, THE Rackwalk_Client SHALL play the Ambient_Sound in a loop at a level at least 12 decibels below the level of the Critical_Chime.
5. WHILE the sound is on, WHEN a State_Sync update adds one or more Critical notifications, THE Rackwalk_Client SHALL play the Critical_Chime once for that update, and at most once in any 10 seconds.
6. WHEN the page becomes hidden, THE Rackwalk_Client SHALL silence every sound within 0.5 seconds.
7. WHILE the sound is on, WHEN the page becomes visible again, THE Rackwalk_Client SHALL resume the Ambient_Sound.
8. WHILE the sound is on and the browser has not yet allowed the page to play sound, THE Rackwalk_Client SHALL state beside the sound control that the sound starts with the User's next click or key press, and start the sound at that input.
9. THE Rackwalk_Client SHALL generate the Ambient_Sound and the Critical_Chime in the browser or take those sounds from the Rackwalk build (Requirement 1, criterion 1).

### Requirement 23: Forced Colors and Increased Contrast

**User Story:** As a User who relies on forced colors or a high-contrast setting, I want the Overlay_Panels to follow my system's choice, so that I can read and use them.

#### Acceptance Criteria

1. WHILE the browser reports `forced-colors: active`, THE Rackwalk_Client SHALL draw the Overlay_Panels in the system colors, with a border on every panel, control, and Health_State badge, and the focus ring in the system color for highlights.
2. WHILE the browser reports `forced-colors: active`, THE Rackwalk_Client SHALL keep the name of the Health_State in text on every badge and the shape of every icon of the Overlay_Panels, drawn in the current text color.
3. WHILE the browser reports `forced-colors: active`, THE Legend SHALL keep each color sample in its own color beside the sample's text name.
4. WHILE the browser reports `prefers-contrast: more`, THE Rackwalk_Client SHALL draw every overlay text style with a contrast ratio of at least 7:1 against its background, every control border and the focus ring with a contrast ratio of at least 4.5:1 against the surface around the border or the ring, and the focus ring at least 3 CSS pixels wide.
5. FOR ALL overlay text styles of the increased-contrast palette, the contrast ratio between text and background SHALL be at least 7:1 (invariant, as Property 23 of hall-view design.md checks 4.5:1 for `OVERLAY_TEXT_STYLES`).
6. FOR ALL viewports of 1366×768 and 1920×1080 CSS pixels and each of the states `forced-colors: active`, `prefers-contrast: more`, and neither, an axe-core check of the Overlay_Panels SHALL report no violation.
7. THE Hall_Renderer SHALL keep drawing the Hall_View canvas in its own colors under `forced-colors: active` and `prefers-contrast: more`, because those colors carry Health_States.

### Requirement 24: Filling Racks From the Middle

**User Story:** As an Operator, I want equipment placed from the middle of each Rack outward, so that a sparse Rack shows its equipment at eye level and I need less 3D navigation to see or reach it.

#### Acceptance Criteria

1. THE Layout_Mapper SHALL place each Equipment item whose Rack_Slots neither the Previous_Layout nor the Layout_Definition gives in the free run of Rack_Slots of its Rack that comes first in the Middle_Out_Order, including the first Equipment item of a new Rack.
2. THE Layout_Mapper SHALL choose the Rack of each such Equipment item by the criteria of hall-model Requirement 3, and choose only the Rack_Slots within that Rack by criterion 1.
3. FOR ALL Inventories mapped with an empty Previous_Layout and no Layout_Definition, in each Rack whose Equipment items all have a height of 1, the occupied Rack_Slots SHALL form one run of consecutive Rack_Slots whose middle lies within one Rack_Slot of the Rack's middle (property).
4. FOR ALL Inventories, Layout_Definitions, and Previous_Layouts, hall-model Requirement 3, criteria 10, 11, 12, 24, and 25 SHALL hold with the Middle_Out_Order (invariant).
5. WHEN the Rackwalk_Backend first maps a Data_Hall whose stored Layout the Layout_Mapper placed before the Middle_Out_Order, or first maps a Data_Hall in which the Rack_Slot count in effect for a Rack's Rack_Kind differs from that Rack's Rack_Slot count in the Previous_Layout, THE Layout_Mapper SHALL place again, within each Rack concerned, the Equipment items that keep their Rack under hall-model Requirement 3 and that no Layout_Definition entry places, one by one in the order of their previous first Rack_Slots, each in the free run that comes first in the Middle_Out_Order of the Rack's Rack_Slot count in effect, keep every Equipment item in its Rack and every Rack in its Row and position, and record the re-placement for Administrators, the Racks concerned being every Rack of the Data_Hall for the first case and each Rack whose Rack_Slot count changed for the second (decisions items 12, 74, and 92).
6. THE Layout_Mapper SHALL make the re-placement of criterion 5 at most once for each Data_Hall for the change to the Middle_Out_Order and at most once for each change of a Rack's Rack_Slot count, and keep hall-model Requirement 3, criterion 12 in every other mapping (decisions items 74 and 92).

### Requirement 25: Tags on Hosts and VMs

**User Story:** As an Operator, I want VMs and hosts to carry their tags as generic resources do, so that I can search and filter them by tag.

#### Acceptance Criteria

1. THE Compute_Extension SHALL declare for the entity kinds Host and VM the field `tags`, of the value type `string-list`, labeled "Tags", marked as a search field and not marked for display.
2. THE Cloud_Adapter SHALL report each tag of a Host or a VM as one entry `<name>=<value>`, with the entries in the order of the tag names by UTF-16 code units, as the Generic_Extension reports the tags of Generic_Resources.
3. THE Production_Adapter for AWS SHALL read the tags of each VM from the instance's tags in the `DescribeInstances` response that the Production_Adapter already reads, so that the credentials of the Cloud_Connection need no new permission.
4. THE Production_Adapter for Azure SHALL read the tags of each VM from the tags of the virtual machine resource that the Production_Adapter already reads, so that the credentials of the Cloud_Connection need no new permission.
5. THE Simulated_Adapter SHALL generate for each Host and each VM from zero to three tags from a fixed list of tag names and values, from the random seed of the Cloud_Connection (hall-model Requirement 1, criterion 6).
6. FOR ALL seeds and Simulated_Adapter settings, generating the Inventory twice SHALL give the same tags (determinism property).
7. THE Rackwalk_Backend SHALL provide the Search_Service with the values of the search fields that the Compute_Extension names for Hosts and VMs, as for Extension entities (hall-model Requirement 8, criterion 15; decisions item 13).

### Requirement 26: Measured Activity

**User Story:** As an Operator, I want to see the CPU, memory, and traffic of each VM and interface where the provider measures them, without flooding the hall with updates, so that load shows on the unit.

The research behind this requirement is decisions item 37. In short: AWS gives CPU and per-VM network traffic through CloudWatch `GetMetricData`, at a price that grows with each metric read, and gives no memory and no per-interface traffic without an agent or flow logs. Azure gives CPU, memory, per-VM traffic, and per-interface traffic through `metrics:getBatch`, at a small price. Reading activity is therefore off by default for the Production_Adapters, and on in the Simulated_Adapter.

#### Acceptance Criteria

1. THE Rackwalk_Backend SHALL read the Activity_Interval of each Cloud_Connection from the Cloud_Connection's adapter settings in the Backend_Configuration or in the saved Cloud_Connection (administration Requirement 1).
2. IF the Activity_Interval of a Cloud_Connection lies outside the values that the glossary gives, THEN THE Rackwalk_Backend SHALL abort startup for a Cloud_Connection of the Backend_Configuration, or refuse to save a Cloud_Connection that an Administrator enters, and name the Cloud_Connection.
3. THE Compute_Extension SHALL declare for the entity kind VM the fields `cpuUtilization`, `memoryUtilization`, `networkInBitsPerSecond`, and `networkOutBitsPerSecond` under the Capability_Set feature `vm-activity`.
4. THE Network_Extension SHALL declare for the Component_Kinds Virtual_Interface and Network_Port the fields `trafficInBitsPerSecond` and `trafficOutBitsPerSecond` under the Capability_Set feature `interface-activity`.
5. WHILE the Activity_Interval of a Cloud_Connection is above 0, THE Cloud_Adapter SHALL read the Activity_Values of the Cloud_Connection once in each Activity_Interval with the Cloud_Connection's credentials, and include each activity feature in the Capability_Set only where the Cloud_Adapter's Provider_Support covers the feature.
6. THE Production_Adapter for AWS SHALL read `cpuUtilization` from the CloudWatch metric `CPUUtilization` and the network values from `NetworkIn` and `NetworkOut` of the `AWS/EC2` namespace through `GetMetricData` over the last complete period of 5 minutes, and report no `memoryUtilization` and no Activity_Value of a Virtual_Interface.
7. THE Production_Adapter for Azure SHALL read `cpuUtilization` from `Percentage CPU`, `memoryUtilization` as 100 minus `Available Memory Percentage`, and the network values from `Network In Total` and `Network Out Total` of each virtual machine, and the traffic of each Virtual_Interface from `BytesReceivedRate` and `BytesSentRate` of the Virtual_Interface's network interface, through `metrics:getBatch` with up to 50 resources in each request, over the last complete period of 5 minutes.
8. THE Simulated_Adapter SHALL generate the Activity_Values of every VM, Virtual_Interface, and Network_Port and the `cpuUtilization` and `memoryUtilization` of every Host as random walks from the random seed of the Cloud_Connection, changing each percentage by at most 20 percentage points in each Activity_Interval.
9. FOR ALL seeds, Simulated_Adapter settings, and read times, the Simulated_Adapter SHALL give the same Activity_Values for the same read time (determinism property).
10. THE Cloud_Adapter SHALL report each percentage Activity_Value rounded down to a multiple of 10, and each traffic Activity_Value as the power of ten of bits per second at or below the measured value, from 0 for no traffic through 1,000 to 100,000,000,000, and change a reported value only when the measured value passes the boundary of the reported step by at least 2 percentage points for a percentage or by at least 20 percent for traffic.
11. THE State_Sync SHALL send the changes of Activity_Values in State_Sync updates of at most 1,000 changed items each, at least 1 second apart; WHERE a change is not yet sent when the next read arrives, THE State_Sync SHALL send the value of the later read in its place, and THE State_Sync SHALL send every changed item within ceil(M / 1,000) seconds, where M is the number of items with Activity_Values in the Data_Hall, so that all changes of a read are sent within the Activity_Interval wherever M is at most 1,000 times the Activity_Interval in seconds.
12. WHILE 50 Users are connected and every Data_Hall is within the scale target, THE State_Sync SHALL deliver each update of Activity_Values within the bounds of hall-model Requirement 7, criteria 3 and 6, counted from the time that the State_Sync forms the update.
13. IF a read of Activity_Values fails, THEN THE Inventory_Service SHALL keep the last Activity_Values, record the failure for Administrators with the Cloud_Connection, and leave the Unavailable mark and the failing-reads state of the Cloud_Connection_Status unchanged.
14. THE Rackwalk_Backend SHALL include in the Cloud_Connection_Status the time of the last successful read of Activity_Values (hall-model Requirement 8, criterion 7; decisions item 15).
15. THE Compute_Extension SHALL declare no default Health_Rule that reads an Activity_Value.
16. THE Network_Extension SHALL declare no default Health_Rule that reads an Activity_Value.
17. THE Rackwalk_Client SHALL provide the compute-vm-server appearance with a CPU Quantity_Gauge and a memory Quantity_Gauge from the VM's Activity_Values as for Hosts (Requirement 4, criterion 2), and the network-port and virtual-interface appearances with a three-step traffic mark from the Component's Activity_Values, where the Cloud_Adapter reports those values.
18. IF the last successful read of Activity_Values of a Cloud_Connection is older than 3 times the Activity_Interval, THEN THE Hall_Renderer SHALL draw the activity Quantity_Gauges and traffic marks of that Cloud_Connection as empty outlines and show the time of the last read in their tooltips.
19. THE Production_Adapter for AWS SHALL need, for Activity_Values, no read action other than `cloudwatch:GetMetricData` in addition to the actions that the README lists (decisions item 37).
20. THE Production_Adapter for Azure SHALL need, for Activity_Values, no role beyond the Reader role that the README names (decisions item 37).
### Requirement 27: Performance and the Reduced_Detail_Mode

**User Story:** As an Operator on an ordinary laptop, I want the finished look to keep the hall smooth, and the Reduced_Detail_Mode to drop the costly parts, so that walking the hall stays practical.

hall-view Requirement 8 still holds at the scale target of Assumption 7 on the Reference_Hardware. Each new effect of this spec has the treatment in the Reduced_Detail_Mode that the table below states. "Kept" means that the Reduced_Detail_Mode draws the effect as without the mode.

| Effect | Requirement | In the Reduced_Detail_Mode |
|---|---|---|
| Rack_Frame, set-back boxes, alternating shades, Blanking_Panels | 2 | Kept |
| Rack_Look tint and top-cap band | 2 | Kept |
| Rack_Slot numbers on the posts | 2 | Left out |
| Bezel, handles, badge, Resource_Category_Icon | 3 | Kept |
| Vent slots, drive bays, port outlines, drive sleds | 3 | Left out |
| Quantity_Gauges and Color_By_Modes | 4 | Kept |
| Floor tiles, Cold_Aisle and Hot_Aisle tints | 5 | Kept |
| Perforation of Cold_Aisle tiles | 5 | Left out |
| Walls, ceiling, door, Cooling_Units, aisle signs, fog | 5 | Kept |
| Light_Fixtures | 6 | Drawn as unlit strips |
| Pools of light, floor sheen, contact shadows, shadows between units, glow | 6 | Left out |
| Power strips and cable managers | 7 | Left out |
| Lanes and risers of Links, brightness per Link | 8 | Kept |
| Shading across a Link, width from speed, tier cue | 8 | Left out: Links drawn as simple lines |
| Text fade, minimum sizes, pattern coverage | 9 | Kept |
| Hover_Outline, Focus_Outline, See_Through_Outline, Off_Screen_Cues, Floor_Guide | 10, 13 | Kept |
| Arrival_Transition, Change_Pulse | 10, 16 | Kept |
| Block_Marks: the outlines and the names of the blocks on the floor | 28 | Kept |
| Block_Tint on the Rack tops with the Row and zone names, in the Overhead_View | 28 | Kept |
| Links dimmed in the Overhead_View | 28 | Kept |
| Multisample anti-aliasing | hall-view design choice 16 | Left out, as before |

#### Acceptance Criteria

1. THE Client_Benchmark SHALL measure hall-view Requirement 8, criteria 1 to 3 against a Data_Hall at the full scale target of Assumption 7 with the Compute_Extension, the Network_Extension, and the Generic_Extension enabled together, drawn in their real appearances with every effect of this spec on.
2. WHILE showing a Data_Hall within the scale target on Reference_Hardware with every View_Layer on, every effect of this spec on, and every Rackwalk_Setting at its default, THE Hall_Renderer SHALL render an average of at least 30 frames per second over each period of 60 consecutive seconds of the Benchmark_Walk (hall-view Requirement 8, criterion 1; decisions item 11).
3. WHEN a User opens a Data_Hall within the scale target on Reference_Hardware over a 50 Mbps connection, THE Hall_Renderer SHALL show a navigable Hall_View within 15 seconds, with the Arrival_Transition counted as navigable from its first frame because the movement keys end it (hall-view Requirement 8, criterion 2).
4. WHEN a State_Sync update changes up to 1,000 Hall_Items and Extension entities without Equipment in total, THE Hall_Renderer SHALL show all of the changes, with the Change_Pulses of Requirement 16, within 1 second of receipt (hall-view Requirement 8, criterion 3).
5. THE Hall_Renderer SHALL draw each frame with a number of draw calls that depends on the enabled kinds and their appearances only, and not on the number of Racks, Equipment items, Components, or Links, and is at most 200 at the full scale target.
6. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL apply to each effect of this spec the treatment that the table of this requirement states.
7. THE Client_Benchmark SHALL report, for the Data_Hall of criterion 1, the average frame rate of the slowest 60 consecutive seconds of the Benchmark_Walk with the Reduced_Detail_Mode inactive, with the Reduced_Detail_Mode active, and with each row of the table turned off one at a time.
8. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL render an average frame rate over the slowest 60 consecutive seconds of the Benchmark_Walk at least as high as with the Reduced_Detail_Mode inactive on the same machine.

### Requirement 28: Zone Blocks on the Floor and From Above

**User Story:** As an Operator, I want each availability zone marked on the floor in its own tint and named where I enter it, and the zones and Rows readable from above with the cables out of the way, so that I always know which zone I am looking at.

hall-view Requirement 11 places the blocks; this requirement draws their marks (hall-view decisions item 52). The marks of a Zone_Block take the hue of the tint that the Availability_Zone Color_By_Mode gives its zone, at the low chroma of the Block_Tint, so that one zone has one hue everywhere and the marks stay as quiet as the Cold_Aisle and Hot_Aisle tints (decisions item 54). The Regional_Block takes a neutral Block_Tint (decisions item 55). The em heights of the names come from the 7 pixels at which Requirement 9, criterion 5 draws a label at full opacity (decisions item 56).

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw on the floor of the current Data_Hall a Block_Mark for each block of hall-view Requirement 11: an outline of the block, and the block's name inside the outline at each end of the block and where the cross aisle enters the block, in colors of the block's Block_Tint (decisions item 53).
2. THE Hall_Renderer SHALL draw the outline of each block as a line 100 millimeters wide that runs across the hall at half the aisle width beyond the faces of the block's Rows that look toward a neighbouring block, toward the wall behind the Hall_Entrance, or toward the far wall, and along the hall at half the aisle width from each side wall, so that the outlines of two neighbouring blocks lie half the aisle width apart in the Block_Aisle between them.
3. THE Hall_Renderer SHALL draw each outline with an On_Screen_Contrast of at least 1.5 against the floor around the line, from the line's coverage of each pixel as Requirement 9, criterion 9 draws the floor tile joints.
4. THE Hall_Renderer SHALL write the name of each block, which is the name of the block's Availability_Zone for a Zone_Block and the statement of hall-view Requirement 1, criterion 3 for the Regional_Block, on the floor inside the block's outline in the cross aisle, centred across the cross aisle, with the near edge of the name the aisle width along the hall beyond the side of the outline nearer the Hall_Entrance, upright for a User who faces away from the Hall_Entrance, and in the end aisle at each side wall, centred along the hall within the outline, upright for a User who faces that side wall.
5. THE Hall_Renderer SHALL write each name of criterion 4 in bold at an em height of at least 300 millimeters, in a color of the block's Block_Tint, with an On_Screen_Contrast of at least 4.5 against the floor around the name (Requirement 9, criterion 11; decisions item 56).
6. IF a name of criterion 4 at the em height of criterion 5 is wider than its place less 0.1 meters at each end, the place being the width of the cross aisle for a name in the cross aisle and the length of the outline along the hall for a name in an end aisle, THEN THE Hall_Renderer SHALL narrow the letters of the name to fit, to no less than 60 percent of their width, and lower the em height of the name only where letters at 60 percent of their width still do not fit.
7. WHILE the camera stands in the pose of the Hall_Entrance at the default aisle width of 2.0 meters and the field of view of 60 degrees (decisions item 113), THE Hall_Renderer SHALL show the name of criterion 4 in the cross aisle of the block nearest the Hall_Entrance wholly inside the camera's field of view, at an em height on screen of at least 7 pixels.
8. WHILE the Overhead_View is active at its greatest height of 30 meters (Requirement 15, criterion 3) with the field of view of 60 degrees, THE Hall_Renderer SHALL show each name of criterion 4 that lies in the lower half of the view and is drawn at the em height of criterion 5 at an em height on screen of at least 7 pixels, at every heading of the camera.
9. THE Hall_Renderer SHALL give each Block_Mark and each text of criterion 12 no tooltip, no highlight, no keyboard focus, and no pointer pick, and SHALL pass a pointer pick through them to what lies beneath, as if they were not drawn (Requirement 1, criterion 6; Requirement 15, criterion 10).
10. FOR ALL Data_Halls and FOR ALL colors that the Hall_Renderer draws from a Block_Tint, as On_Screen_Colors on the canvas and as drawn on the Overview_Map, the CIEDE2000 color difference from each Health_State color SHALL be at least 20, the difference that Requirement 1, criterion 8 asks of Decoration (invariant).
11. WHILE the Overhead_View is active, THE Hall_Renderer SHALL draw the top face of each Rack in a color of the Block_Tint of the block of the Rack's Row, in every Color_By_Mode, with an On_Screen_Contrast of at least 1.29 against the front face of the Rack's Rack_Frame (Requirement 2, criterion 4), and keep the frame tint of the Rack_Look on every other face of the Rack_Frame (decisions item 58).
12. WHILE the Overhead_View is active, THE Hall_Renderer SHALL write on the top faces of the Racks of each Row, once on each side of the Cable_Tray above the Row and outside the width of the Cable_Tray, along the Row, the Short_Row_Name and the name of the Row's Availability_Zone, or, for a Row of the Regional_Block, the Short_Row_Name and the statement of hall-view Requirement 1, criterion 3, in bold at an em height of at least 280 millimeters, with an On_Screen_Contrast of at least 4.5 against the top face around the text, and narrowed to fit the length of the Row's Racks less 0.1 meters at each end as criterion 6 narrows a name.
13. WHILE the Overhead_View is active at its greatest height of 30 meters with the field of view of 60 degrees, THE Hall_Renderer SHALL show, for each Row whose Racks lie in the lower half of the view, at least one of the two texts of criterion 12 unhidden by the Cable_Tray and, where drawn at the em height of criterion 12, at an em height on screen of at least 7 pixels, at every heading of the camera.
14. WHILE the Overhead_View is active, THE Hall_Renderer SHALL keep each Equipment face in the colors of the active Color_By_Mode (Requirement 4, criterion 6) and the Rack label on the front and rear faces of each top cap with the lines of Requirement 9, criterion 2 and Requirement 4, criterion 10, so that the text of criterion 12 is the only text on the top face of a Rack (decisions item 58).
15. WHILE the Overhead_View is active, THE Hall_Renderer SHALL draw each Link other than the Links of criterion 16 as Requirement 14, criterion 2 draws a Link that is a Dimmed_Item, with the Link's hue kept (decisions item 59).
16. WHILE the Overhead_View is active, THE Hall_Renderer SHALL draw at the full strength of the Link's own color each Link that is the Selected_Item or connects a Component that is the Selected_Item or belongs to the Selected_Item, each Link that carries the Selected_Item highlight, an Association_Highlight, the Health_Summary highlight, the Hover_Outline, the Focus_Outline, or the See_Through_Outline, and each Link whose Health_State is Degraded or Critical, except a Link that criterion 17 dims.
17. WHILE a Filter is active, THE Hall_Renderer SHALL draw each Link that the Filter makes a Dimmed_Item (Requirement 14, criterion 2) as a Dimmed_Item whether or not the Overhead_View is active, and dim no Link in the Overhead_View further than Requirement 14, criterion 2 dims a Dimmed_Item (decisions item 59).
18. WHILE the Overhead_View is active, THE Hall_Renderer SHALL draw the Cable_Trays and the Rack_Beacons as while the Overhead_View is inactive, each Rack_Beacon in the color of its Health_State (hall-view Requirement 3, criterion 2) or as a Dimmed_Item of Requirement 14, criterion 3.
19. FOR ALL Data_Halls, selections, highlights, and Filters, the set of Links that the Hall_Renderer draws dimmed while the Overhead_View is active SHALL equal the set of Links that criterion 16 does not name, together with the Links that the Filter makes Dimmed_Items (model-based property).
20. THE Hall_Renderer SHALL draw the outline of each block on the Overview_Map (hall-view Requirement 11, criteria 12 and 13) in a color of the block's Block_Tint, with a contrast ratio of at least 3 against the Overview_Map background around the outline (decisions item 54).

### Requirement 29: Face Designs and Names on the Face

**User Story:** As an Operator, I want every unit to carry its entity's name and a face that all units of its type share, so that I can identify equipment from the aisle and tell types apart at a glance.

Each Face_Design is painted once and shared by every Equipment item of its appearance or variant, so that one Data_Hall of up to 42,500 Equipment items needs no texture per unit (decisions item 95). The Status_LED with its Health_State icon, the face markers (Requirement 32), the Quantity_Gauges, and the Component_Area stay on the face, laid out again in the zones of criterion 2. The sizes of the parts are in Requirement 30.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL provide a Face_Design with each Equipment appearance of Requirement 3, criteria 1 to 4, with each Resource_Category pattern of Requirement 33, and with each Switch variant of Requirement 34, and THE Hall_Renderer SHALL draw the front face of each Equipment item in the Face_Design of its appearance or variant.
2. THE Hall_Renderer SHALL draw each Face_Design across the 0.480-meter face with, from the viewer's left, a margin of 6 millimeters, a rack ear 14 millimeters wide with one screw, the Name_Zone 140 millimeters wide, the Pattern_Zone 210 millimeters wide, the Control_Zone 90 millimeters wide, a second rack ear 14 millimeters wide, and a margin of 6 millimeters.
3. THE Hall_Renderer SHALL draw each Face_Design with a vertical gradient whose top edge is lighter than its bottom edge by an On_Screen_Contrast between 1.05 and 1.15.
4. THE Hall_Renderer SHALL show the name of the entity that each Equipment item represents on the upper line of the Name_Zone of the item's front face, in a monospaced font that the Rackwalk build bundles (Requirement 9, criterion 1), at the em height of Requirement 30 and within the name's Text_Window (Requirement 31).
5. THE Hall_Renderer SHALL draw on the lower line of the Name_Zone the Quantity_Gauges of the appearance (Requirement 4, criteria 1 and 2; Requirement 26, criterion 17) or, on a Sealed_Unit, the Resource_Category_Icon and the provider type label (Requirement 33, criterion 3).
6. THE Hall_Renderer SHALL draw the Kind_Tag of each Face_Design that has a Kind_Tag at the left end of the Pattern_Zone (Requirement 32).
7. THE Hall_Renderer SHALL draw in the Control_Zone of each front face the Status_LED with its Health_State icon (hall-view Requirement 3, criteria 1 and 4) and, on a VM_Server, the Power_Button right of them (Requirement 36), and SHALL draw the Control_Zone with a relative luminance lower than that of the Name_Zone and of the average of the Pattern_Zone.
8. THE Rackwalk_Client SHALL provide the compute-host-server Face_Design with a Pattern_Zone of a row of drive bays, each with an outline, a handle bar along its lower edge, and a light in an upper corner.
9. THE Rackwalk_Client SHALL provide the compute-vm-server Face_Design with a Pattern_Zone of vertical vent slits right of the Kind_Tag, at the width and pitch of Requirement 30.
10. THE Rackwalk_Client SHALL provide the network-switch Face_Design with a Pattern_Zone of two rows of sixteen ports right of the Kind_Tag, each port with a link light above it, and two uplink slots at the right end of the Pattern_Zone.
11. THE Hall_Renderer SHALL draw every light of a drive bay and every link light of a port of a Face_Design in one neutral color whose CIEDE2000 color difference from each Health_State color is at least 20, the same whatever the state of the Equipment item (decisions item 65).
12. THE Hall_Renderer SHALL draw the rear face of each Equipment item without a Pattern_Zone, with the Status_LED and its Health_State icon, the Kind_Tag plate of Requirement 32, criterion 7, the Type_Accent of Requirement 35, and the Component_Area.
13. THE Hall_Renderer SHALL lay out the Component_Area of a front face in the part of the Pattern_Zone right of the Kind_Tag, or in the whole Pattern_Zone of a Face_Design without a Kind_Tag, and the Component_Area of a rear face in the part of the face that the parts of criterion 12 leave free, so that no Component marker or label covers a Text_Window, the Kind_Tag, the Status_LED with its icon, the Power_Button, a Quantity_Gauge, or the Type_Accent (Requirement 3, criterion 10; decisions item 90).
14. THE Hall_Renderer SHALL draw the Face_Designs with a number of textures and a number of draw calls that depend on the registered appearances and variants only, and not on the number of Equipment items (Requirement 27, criterion 5; decisions item 95).
15. FOR ALL Face_Designs and FOR ALL face heights from 33.5 millimeters to 1.796 meters, each part of criteria 4 to 13 SHALL lie within its zone, and no two of those parts SHALL overlap (invariant).

### Requirement 30: Sizes as Shares of the Face Height

**User Story:** As an Operator, I want the parts of a face to grow with the face, so that a taller unit shows its name and its power symbol larger instead of more empty margin.

Each part of a Face_Design takes the share of the face height that the table gives, held between the smallest and the largest size of the table. The widths of the zones of Requirement 29, criterion 2 stay, because every face stays 0.480 meters wide. A face of one Rack_Slot is 33.5 millimeters tall in a Rack of 48 Rack_Slots, 41 millimeters in a Rack of 40, 56 millimeters in a VM_Rack of 30, and 86 millimeters in a Host_Rack of 20 (Measurement conventions; decisions item 96).

| Part | Share of the face height | Smallest | Largest |
|---|---|---|---|
| Em height of the name | 0.42 | 12 mm | 24 mm |
| Em height of the provider type label of a Sealed_Unit | 0.30 | 9 mm | 18 mm |
| Side of the Resource_Category_Icon of a Sealed_Unit | 0.30 | 9 mm | 18 mm |
| Height of each Quantity_Gauge | 0.12 | 3 mm | 8 mm |
| Height of the Kind_Tag plate | 0.50 | 12 mm | 28 mm |
| Em height of the Kind_Tag letters | 0.36 | 9 mm | 20 mm |
| Side of the Status_LED and of its Health_State icon | 0.30 | 8 mm | 20 mm |
| Diameter of the cap of the Power_Button | 0.41 | 13 mm | 26 mm |
| Outer diameter of the ring of the Power_Button | 0.51 | 16 mm | 32 mm |
| Height of the Power_State symbol on the cap | 0.27 | 9 mm | 17 mm |
| Width of the Type_Accent | 0.25 | 10 mm | 14 mm |
| Height of the Type_Accent | 0.80 | 26 mm | 80 mm |
| Diameter of the screw of each rack ear | 0.14 | 4 mm | 8 mm |
| Height of a drive bay | 0.70 | 23 mm | 70 mm |
| Height of the handle bar of a drive bay | 0.08 | 2 mm | 6 mm |
| Side of a light of a drive bay or a port | 0.06 | 2 mm | 5 mm |
| Width of a vent slit, at a pitch of twice the width | 0.054 | 2 mm | 4 mm |
| Side of a port of a Switch | 0.17 | 6 mm | 8 mm |

#### Acceptance Criteria

1. THE Hall_Renderer SHALL size each part of a Face_Design that the table of this requirement names as the table's share of the face height, held between the table's smallest and largest size for the part.
2. THE Hall_Renderer SHALL keep the widths of the zones of Requirement 29, criterion 2 at every face height.
3. WHILE VM_Slots_Per_Rack is 30, THE Hall_Renderer SHALL draw on the front face of each VM_Server the name at an em height of at least 23 millimeters and the Power_State symbol on the cap of the Power_Button at least 15 millimeters tall (decisions item 96).
4. IF the parts of a face at their smallest sizes do not fit the zones of the face, THEN THE Hall_Renderer SHALL leave out parts in this order until the remaining parts fit: first the lights and details of the Pattern_Zone, then the Quantity_Gauges, then the Type_Accent, then the letters of the Kind_Tag, then the name, and SHALL keep the Status_LED with its Health_State icon, the Power_Button, the average tone of the Pattern_Zone, and the Kind_Tag plate.
5. FOR ALL Face_Designs and FOR ALL face heights from 33.5 millimeters to 1.796 meters, which are the faces of one to 48 Rack_Slots, every part SHALL take its size of criterion 1, so that criterion 4 leaves out no part (invariant; decisions item 96).

### Requirement 31: Text That Stays in Its Window

**User Story:** As an Operator, I want every text on a face to stay in its own place, cut cleanly when it is long and shown in full when I point at the unit, so that no label runs over an icon and I can still read a long name.

Before 2026-12-03 the provider type label of a Generic_Equipment face was centred in its badge, drawn smaller where it was long, and could run over the Resource_Category_Icon at the badge's left end (decisions item 110). This requirement gives every text a Text_Window of its own and one em height.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL give each text on a face a Text_Window of its own: the name on the upper line of the Name_Zone, the provider type label right of the Resource_Category_Icon on the lower line of the Name_Zone of a Sealed_Unit, and the letters of the Kind_Tag within the Kind_Tag plate.
2. THE Hall_Renderer SHALL draw each text of a face at the one em height that Requirement 30 gives the text, whatever the length of the text.
3. WHEN a text fits its Text_Window, THE Hall_Renderer SHALL draw the whole text.
4. IF a text is wider than its Text_Window, THEN THE Hall_Renderer SHALL cut the text with an ellipsis at its start, so that the text keeps its end, for a name and for a field label alike (decisions item 97).
5. FOR ALL names, field values, Type_Codes, and face heights from 33.5 millimeters to 1.796 meters, every drawn text SHALL lie inside its Text_Window, and no Text_Window SHALL overlap the Resource_Category_Icon, the Status_LED with its Health_State icon, a Kind_Tag plate other than the plate that holds it, a Quantity_Gauge, the Power_Button, or the Type_Accent (invariant).
6. WHILE an Equipment item is under the pointer, has keyboard focus, or is the Selected_Item, and reduced motion is not requested, THE Hall_Renderer SHALL scroll each cut text of the item's faces through its Text_Window: the text shows from its start for 1.0 second, then moves one code point every 250 milliseconds until its last code point stands at the end of the Text_Window, pauses there for 1.5 seconds, and starts again from its start (decisions items 70 and 97).
7. WHILE a text scrolls, THE Hall_Renderer SHALL show in its Text_Window only whole code points of the text, without an ellipsis.
8. WHEN none of the three conditions of criterion 6 holds any longer for an Equipment item, THE Hall_Renderer SHALL draw each text of the item in its cut form of criterion 4 in the next frame.
9. WHERE reduced motion is requested, THE Hall_Renderer SHALL draw each cut text in its cut form of criterion 4 at all times, leaving the full value to the tooltip of hall-view Requirement 3, criterion 11.
10. THE Rackwalk_Client SHALL announce nothing through the Screen_Reader_Live_Region for a step of a scroll.
11. WHILE an Equipment item is under the pointer, has keyboard focus, or is the Selected_Item, THE Hall_Renderer SHALL draw the Text_Windows of the item lit by a backlight, and SHALL draw the Text_Windows of every other Equipment item unlit (decisions item 70).
12. THE Hall_Renderer SHALL draw the backlight of a lit Text_Window in a neutral color of a CIELAB chroma of at most 4, with a CIEDE2000 color difference of at least 15 from each Health_State color (Requirement 4, criterion 11), a relative luminance lower than that of each Health_State color, and an On_Screen_Contrast of at least 1.3 against the same Text_Window unlit.
13. THE Hall_Renderer SHALL draw each text of a face with an On_Screen_Contrast of at least 4.5 against its Text_Window lit and unlit (Requirement 9, criterion 11), and keep the On_Screen_Contrast of at least 3 of each Status_LED against the face around it while the Text_Windows of its face are lit (Requirement 7, criterion 3).
14. THE Rackwalk_Client SHALL measure the contrasts of Requirement 2 on Equipment items whose Text_Windows are unlit.
15. FOR ALL states of the pointer, the keyboard focus, and the selection, at most three Equipment items SHALL have lit Text_Windows (invariant).
16. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL keep the lit Text_Windows and the scroll of this requirement as part of the hover, focus, and selection feedback of Requirement 10, criteria 1 to 3.

### Requirement 32: Face Markers Without the Band

**User Story:** As an Operator, I want the marker of each kind to be the pattern of its face with a small tag of letters, so that the width that the old marker band took goes to the name, and the kind still shows from far away.

Before 2026-12-03 a face marker was a band 80 millimeters wide with letters beside it: a hatch and VM, a dot grid and RES, stacked bars and STO, port outlines and SW, and a dashed port band and VSW (decisions item 110). At a distance the band and the Pattern_Zone show only their average tone, so this requirement makes the tone of the Pattern_Zone carry the kind. hall-view Requirement 1, criteria 4 to 6 keep their wording.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL provide the VM_Marker as the vent-slit Pattern_Zone of the compute-vm-server Face_Design together with the Kind_Tag VM on the front face, and as the Kind_Tag plate with the letters VM on the rear face (hall-view Requirement 1, criteria 4 and 5).
2. THE Rackwalk_Client SHALL provide the Switch marker as the port Pattern_Zone of the network-switch Face_Design together with the Kind_Tag SW on the front face, and as the Kind_Tag plate with the letters SW on the rear face (network-topology Requirement 10, criterion 2).
3. FOR ALL Layouts, every VM_Server SHALL show the VM_Marker of criterion 1 on its front and rear faces, and no Host_Server SHALL show the vent-slit Pattern_Zone or a Kind_Tag (invariant; hall-view Requirement 1, criterion 4).
4. FOR ALL pairs of a VM_Server Face_Design, a Host_Server Face_Design, a Switch Face_Design of Requirement 34, and a Sealed_Unit Face_Design of Requirement 33 that belong to two different ones of these four groups, the average On_Screen_Colors of the two Pattern_Zones, each including its Kind_Tag, SHALL differ by an On_Screen_Contrast of at least 1.25 (invariant; decisions item 98).
5. THE Hall_Renderer SHALL draw each Pattern_Zone and each Kind_Tag plate at least 2 pixels wide and 2 pixels tall at every distance at which the Hall_Renderer draws the Status_LED of the same face (hall-view Requirement 1, criterion 6; Requirement 9, criterion 6).
6. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL keep the average tone of each Pattern_Zone and each Kind_Tag (Requirement 3, criterion 11).
7. THE Hall_Renderer SHALL draw on the rear face of each Equipment item whose Face_Design has a Kind_Tag the Kind_Tag plate in a color within an On_Screen_Contrast of 1.1 of the average On_Screen_Color of that Face_Design's Pattern_Zone, with the letters of the Kind_Tag (decisions item 69).
8. THE Hall_Renderer SHALL keep the properties of the bugfix `component-labels-and-marker-overlap` with the reserved areas of the Face_Designs of Requirement 29, criterion 13 in place of the marker band and its letters (decisions item 90).

### Requirement 33: Sealed Units

**User Story:** As an Operator, I want managed services drawn as closed units with a pattern for each kind of service, so that nobody takes a database for a server and I can tell a queue from a disk from the aisle.

The flat pattern of each Resource_Category is printed on the closed plate, right of the Kind_Tag:

| Resource_Category | Flat pattern |
|---|---|
| compute | four wide vertical bars |
| storage | three stacked horizontal bands |
| database | two rows of discs |
| network | a row of chevrons pointing right |
| security and identity | a diamond lattice |
| containers | a row of five square box outlines |
| messaging and integration | three rows of dashes |
| analytics | six bars rising from left to right |
| management | a fine grid of dots |
| other | one wide band at mid-height |

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL provide the generic-unit and the generic-storage-unit appearances as Sealed_Units: a closed front face without a handle, a bay, a sled, a vent, a port, or any other part that suggests something to open, pull, or plug, and without a Power_Button.
2. THE Hall_Renderer SHALL print on the Pattern_Zone of each Sealed_Unit, right of its Kind_Tag, the flat pattern that the table of this requirement gives the Resource_Category of the unit's provider type (Requirement 3, criterion 6; decisions items 66 and 99).
3. THE Hall_Renderer SHALL draw on the lower line of the Name_Zone of each Sealed_Unit the Resource_Category_Icon of the unit's Resource_Category and, right of the icon, the Text_Window of the provider type label (generic-resources Requirement 5, criterion 2, and Requirement 12, criterion 2).
4. FOR ALL pairs of the ten flat patterns, and FOR ALL pairs of one flat pattern and one Face_Design of Requirement 3, criteria 1 to 3, or of Requirement 34, Requirement 3, criterion 8 SHALL hold (invariant).
5. THE Hall_Renderer SHALL draw the Kind_Tag plate of each Storage_Equipment item with a double border and the Kind_Tag plate of each Generic_Equipment item with a single border, on the front and the rear faces, so that Storage_Equipment differs from Generic_Equipment without color perception (generic-resources Requirement 12, criterion 2; decisions item 99).
6. FOR ALL Sealed_Units, the Face_Design SHALL be the one that the unit's appearance and the Resource_Category of its provider type give, so that two Sealed_Units of one appearance and one Resource_Category have the same Face_Design apart from their names, Type_Codes, provider type labels, and Type_Accents (invariant).

### Requirement 34: Switches That Stand for Networks

**User Story:** As an Operator, I want a switch that stands for a subnet or a virtual network to look like a switch and to say which of the two it stands for, so that I can tell it from a physical switch and from each other without reading.

network-topology Requirement 2, criterion 9 declares the represents field of the Switch entity kind, and network-topology Requirement 14 makes the Cloud_Adapters report it for each Virtual_Switch. The criteria below are conditions on that field, so they hold for every Switch, whether or not a Cloud_Adapter reports Virtual_Switches. The look of the Links that end at such a Switch belongs to network-topology (decisions items 67 and 100).

#### Acceptance Criteria

1. WHERE a Switch reports no value of the represents field, THE Rackwalk_Client SHALL draw the Switch's Switch_Equipment in the network-switch Face_Design of Requirement 29, criterion 10, with the Kind_Tag SW.
2. WHERE a Switch reports the value subnet of the represents field, THE Rackwalk_Client SHALL draw the Switch's Switch_Equipment in the subnet variant of the network-switch Face_Design: the two rows of sixteen ports drawn as dashed outlines without link lights and one uplink slot, with the Kind_Tag of the letters of the Virtual_Switch marker (network-topology Requirement 10, criterion 12) and the text SUBNET beside the Kind_Tag.
3. WHERE a Switch reports the value virtual network of the represents field, THE Rackwalk_Client SHALL draw the Switch's Switch_Equipment in the virtual-network variant of the network-switch Face_Design: a row of eight uplink slots drawn as dashed outlines and no other ports, with the Kind_Tag of the letters of the Virtual_Switch marker and the text VNET beside the Kind_Tag.
4. FOR ALL pairs of the network-switch Face_Design, the subnet variant, and the virtual-network variant, Requirement 3, criterion 8 SHALL hold with a region of the Pattern_Zone that holds no text, so that the three differ by more than text and without color perception (invariant).
5. THE Rackwalk_Client SHALL draw every Switch_Equipment item without a Power_Button.
6. THE Hall_Renderer SHALL apply Requirement 8, criteria 1 to 6, 10, and 11 to every Link, including each Link that ends at a Component of the Switch_Equipment of a Switch that reports a value of the represents field, and Requirement 8, criteria 7 to 9 to Network_Cables only.

### Requirement 35: Type Codes and Type Accents

**User Story:** As an Operator, I want managed services and VMs marked with a short code and a colored bar, so that I can see which units share a type or a name stem, from farther away than I can read.

The Type_Code of each provider type that the Resource_Category mapping of Requirement 3, criterion 6 names is given below, compared without regard to letter case. Two types may share a code, because the provider type label names the type in full (decisions item 101).

| Resource_Category | Provider type and Type_Code |
|---|---|
| compute | `ec2:instance` EC2, `ec2:image` AMI, `ec2:launch-template` LT, `ec2:dedicated-host` DH, `autoscaling:autoScalingGroup` ASG, `lambda:function` FN, `elasticbeanstalk:environment` EB, `lightsail:Instance` LS, `Microsoft.Compute/virtualMachines` AVM, `Microsoft.Compute/virtualMachineScaleSets` VMSS, `Microsoft.Compute/availabilitySets` AVS, `Microsoft.Compute/images` IMG, `Microsoft.Compute/galleries` GAL, `Microsoft.Compute/virtualMachines/extensions` EXT, `Microsoft.Web/sites` APP, `Microsoft.Web/serverFarms` ASP, `Microsoft.Batch/batchAccounts` BAT |
| storage | `s3:bucket` S3, `ec2:volume` EBS, `elasticfilesystem:file-system` EFS, `fsx:file-system` FSX, `Microsoft.Storage/storageAccounts` STA, `Microsoft.Compute/disks` DSK, `Microsoft.NetApp/netAppAccounts` ANF, `disk` DSK, `storage bucket` BKT, `ec2:snapshot` SNAP, `backup:backup-vault` BKV, `glacier:vaults` GLA, `Microsoft.Compute/snapshots` SNAP, `Microsoft.RecoveryServices/vaults` RSV, `Microsoft.DataProtection/backupVaults` BKV |
| database | `database` DB, `rds:db` RDS, `rds:cluster` RDSC, `rds:snapshot` RDSS, `rds:cluster-snapshot` RCS, `dynamodb:table` DDB, `elasticache:cluster` ECC, `elasticache:replicationgroup` ECRG, `docdb-elastic:cluster` DOCD, `neptune:cluster` NEP, `Microsoft.Sql/servers` SQL, `Microsoft.Sql/servers/databases` SQDB, `Microsoft.Sql/managedInstances` SQMI, `Microsoft.DBforPostgreSQL/flexibleServers` PG, `Microsoft.DBforMySQL/flexibleServers` MY, `Microsoft.DocumentDB/databaseAccounts` COS, `Microsoft.Cache/Redis` RED |
| network | `load balancer` LB, `ec2:vpc` VPC, `ec2:subnet` SUB, `ec2:network-interface` ENI, `ec2:internet-gateway` IGW, `ec2:natgateway` NAT, `ec2:route-table` RT, `ec2:elastic-ip` EIP, `ec2:transit-gateway` TGW, `ec2:vpc-endpoint` VPCE, `ec2:vpc-peering-connection` PCX, `ec2:dhcp-options` DHCP, `elasticloadbalancing:loadbalancer` ELB, `elasticloadbalancing:loadbalancer/app` ALB, `elasticloadbalancing:loadbalancer/net` NLB, `elasticloadbalancing:targetgroup` TG, `cloudfront:distribution` CF, `route53:hostedzone` R53, `globalaccelerator:accelerator` GA, `Microsoft.Network/virtualNetworks` VNET, `Microsoft.Network/networkInterfaces` NIC, `Microsoft.Network/publicIPAddresses` PIP, `Microsoft.Network/loadBalancers` LB, `Microsoft.Network/applicationGateways` AGW, `Microsoft.Network/natGateways` NAT, `Microsoft.Network/routeTables` RT, `Microsoft.Network/dnszones` DNS, `Microsoft.Network/privateDnsZones` PDNS, `Microsoft.Network/privateEndpoints` PE, `Microsoft.Network/virtualNetworkGateways` VNG, `Microsoft.Network/frontDoors` AFD, `Microsoft.Cdn/profiles` CDN |
| security and identity | `ec2:security-group` SG, `ec2:network-acl` NACL, `ec2:key-pair` KEY, `iam:role` ROLE, `iam:user` USER, `iam:group` GRP, `iam:policy` POL, `kms:key` KMS, `secretsmanager:secret` SEC, `acm:certificate` CERT, `wafv2:webacl` WAF, `cognito-idp:userpool` COG, `guardduty:detector` GD, `Microsoft.Network/networkSecurityGroups` NSG, `Microsoft.Network/azureFirewalls` FW, `Microsoft.Network/firewallPolicies` FWP, `Microsoft.KeyVault/vaults` KV, `Microsoft.ManagedIdentity/userAssignedIdentities` UAI, `Microsoft.Compute/sshPublicKeys` SSH |
| containers | `ecs:cluster` ECS, `ecs:service` ECSS, `ecs:task-definition` TASK, `eks:cluster` EKS, `eks:nodegroup` NG, `ecr:repository` ECR, `Microsoft.ContainerService/managedClusters` AKS, `Microsoft.ContainerRegistry/registries` ACR, `Microsoft.ContainerInstance/containerGroups` ACI, `Microsoft.App/containerApps` ACA, `Microsoft.App/managedEnvironments` ACAE |
| messaging and integration | `queue` QUE, `sqs:queue` SQS, `sns:topic` SNS, `events:rule` EVR, `events:event-bus` EVB, `states:stateMachine` SFN, `apigateway:restapis` API, `mq:broker` MQ, `Microsoft.ServiceBus/namespaces` SB, `Microsoft.EventHub/namespaces` EH, `Microsoft.EventGrid/topics` EGT, `Microsoft.EventGrid/systemTopics` EGST, `Microsoft.Logic/workflows` LA, `Microsoft.ApiManagement/service` APIM |
| analytics | `kinesis:stream` KDS, `firehose:deliverystream` KDF, `kafka:cluster` MSK, `glue:job` GLJ, `glue:database` GLDB, `glue:crawler` GLC, `athena:workgroup` ATH, `redshift:cluster` RS, `es:domain` OS, `elasticmapreduce:cluster` EMR, `Microsoft.Synapse/workspaces` SYN, `Microsoft.DataFactory/factories` ADF, `Microsoft.Databricks/workspaces` DBX, `Microsoft.Kusto/clusters` ADX, `Microsoft.StreamAnalytics/streamingjobs` ASA |
| management | `logs:log-group` LOG, `cloudwatch:alarm` ALM, `cloudwatch:dashboard` DSH, `cloudformation:stack` CFN, `cloudtrail:trail` CT, `ssm:parameter` PRM, `ssm:document` SSMD, `config:config-rule` CFG, `Microsoft.Insights/components` AI, `Microsoft.Insights/actionGroups` AG, `Microsoft.Insights/metricAlerts` MA, `Microsoft.Insights/scheduledQueryRules` SQR, `Microsoft.OperationalInsights/workspaces` LAW, `Microsoft.Automation/automationAccounts` AA, `Microsoft.Portal/dashboards` DSH |

#### Acceptance Criteria

1. THE Hall_Renderer SHALL show on the Kind_Tag of each Sealed_Unit, as plain text and without a logo of a provider (decisions item 39), the Type_Code of the unit's provider type, or RES on a Generic_Equipment item and STO on a Storage_Equipment item where the unit reports no provider type or criterion 3 gives no character, in place of the letters RES of Generic_Equipment and STO of Storage_Equipment (decisions item 78).
2. THE Rackwalk_Client SHALL take the Type_Code of each provider type that the table of this requirement names from that table, comparing the provider type without regard to letter case.
3. IF the table of this requirement does not name a provider type, THEN THE Rackwalk_Client SHALL derive the Type_Code from the provider type: for a type of the form `service:resource` whose part before the first colon holds no slash, the first four letters and digits of that part; for a type that begins with `Microsoft.` and holds a slash, the initials of the words of the part after the last slash, where a word begins at the start and at each upper-case letter that follows a lower-case letter or a digit, up to four initials; for every other type, the initials of the words separated by spaces, hyphens, underscores, dots, colons, or slashes, up to four initials; in each case in upper case, and the first three letters and digits of the same part in upper case where the initials give fewer than two characters (decisions item 101).
4. IF a Type_Code derived by criterion 3 is VM, SW, or VSW, THEN THE Rackwalk_Client SHALL append the letter X to it.
5. FOR ALL strings given as a provider type, the Type_Code SHALL consist of one to four characters from A to Z and 0 to 9, SHALL be none of VM, SW, and VSW, and SHALL be the same on every call (property).
6. THE Hall_Renderer SHALL draw one Type_Accent on the left rack ear of the front face and at the left edge of the rear face of each VM_Server and of each Sealed_Unit that reports a provider type, and SHALL draw no Type_Accent on Host_Servers, on Switch_Equipment, and on Sealed_Units that report no provider type.
7. THE Rackwalk_Client SHALL choose the color of each Type_Accent as the entry of the Type_Accent palette whose index, counted from 0, is the 32-bit FNV-1a hash of the UTF-8 bytes of the key, with the offset basis 2166136261 and the prime 16777619, taken modulo the number of palette entries, the key being the provider type in lower case for a Sealed_Unit and the Name_Stem of the VM's name for a VM_Server (decisions items 79 and 102).
8. THE Rackwalk_Client SHALL write lower case by the Unicode default case conversion, which does not depend on the locale.
9. THE Rackwalk_Client SHALL take as the Name_Stem of a name the name in lower case with the run of ASCII digits at its end removed and then the run of hyphens, underscores, dots, and spaces at its end removed, or the whole name in lower case where nothing is left.
10. FOR ALL names and provider types, the color of the Type_Accent SHALL be the same on every call, two VMs whose names have one Name_Stem SHALL have one Type_Accent color, and two Sealed_Units whose provider types are equal without regard to letter case SHALL have one Type_Accent color (property).
11. THE Rackwalk_Client SHALL give the Type_Accent palette 12 colors, each with a CIEDE2000 color difference of at least 15 from each Health_State color and from each other color of the palette (Requirement 4, criteria 11 and 12).
12. THE Hall_Renderer SHALL draw each Type_Accent at the size of Requirement 30, outside the Pattern_Zone, every Text_Window, and the Component_Area, from its coverage of each pixel (Requirement 9, criterion 9), with no smallest size in pixels, so that it fades into its average color with distance (decisions item 102).
13. THE Hall_Renderer SHALL draw each Type_Accent in its palette color in every Color_By_Mode, and draw it as part of its Equipment item where the Filter dims the item (Requirement 14, criterion 2).
14. THE Rackwalk_Client SHALL take the Type_Code and the Type_Accent from the names and the provider type fields that the displayed state already holds (Requirement 1, criteria 2 and 3), and THE Hall_Renderer SHALL keep both while the Reduced_Detail_Mode is active.

### Requirement 36: The Power Button

**User Story:** As an Operator, I want to power a VM on or off by pressing a button on its unit, with the same confirmation and feedback as the Front_Panel, so that I can act where I stand.

The Power_Button is a second control for the existing Operations Power_On and Power_Off, beside the controls of the Front_Panel in Interactive_Mode, and adds no Operation. The ring shows the displayed Power_State and never shows the expected state before the provider reports it: this is vm-operations Requirement 5 applied to the button (decisions items 63, 64, 77, and 103).

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL provide the compute-vm-server appearance with the Power_Button as the Power_Indicator in the Control_Zone of the front face, with the cap and the ring at the sizes of Requirement 30.
2. THE Rackwalk_Client SHALL give each Power_Button a pick target at least 40 millimeters wide and as tall as the face, centred on the button, clipped to the face, and covering no part of the face other than the Power_Button and the right rack ear.
3. WHILE the camera is within Interaction_Distance of a VM_Server's Front_Panel, WHEN the User presses the primary pointer button on the pick target of the Power_Button, the VM's displayed Power_State is Stopped, Power_On is offered for the VM (vm-operations Requirement 2, criterion 3), and the Operation_Permission of the User's Cloud_Identity for Power_On on the VM is Permitted (vm-operations Requirement 6, criteria 4 and 6), THE Rackwalk_Client SHALL request Power_On without a Confirmation_Dialog (vm-operations Requirement 4, criterion 6).
4. WHILE the camera is within Interaction_Distance of a VM_Server's Front_Panel, WHEN the User presses the primary pointer button on the pick target of the Power_Button, the VM's displayed Power_State is Running, Power_Off is offered for the VM, and the Operation_Permission for Power_Off on the VM is Permitted, THE Rackwalk_Client SHALL request Power_Off through the Confirmation_Dialog (vm-operations Requirement 4, criterion 1).
5. IF the User presses the primary pointer button on the pick target of the Power_Button while the camera is within Interaction_Distance and neither criterion 3 nor criterion 4 applies, because the Session holds no Cloud_Identity for the VM's Cloud_Connection, the Operation is not offered, the Operation_Permission is Refused, Unknown, or not determined within the last 5 minutes, or the displayed Power_State is other than Running and Stopped, THEN THE Rackwalk_Client SHALL put the VM_Server's Front_Panel in Interactive_Mode, which explains each of these cases (decisions item 64).
6. WHILE the camera is farther than Interaction_Distance from a VM_Server's Front_Panel, THE Rackwalk_Client SHALL treat a press of the primary pointer button on the pick target of the Power_Button as a press on the VM_Server's front face (decisions item 63).
7. WHEN the User presses the Power_Button, THE Rackwalk_Client SHALL keep the Selected_Item as it was before the press (decisions item 77).
8. WHEN the Rackwalk_Client takes a press of the Power_Button under criterion 3, 4, or 5, THE Hall_Renderer SHALL draw the cap darker and at 85 percent of its diameter for 200 milliseconds, a press form that differs from every Ring_Form, or, where reduced motion is requested, darker at its full diameter.
9. WHILE the pointer rests on the pick target of a Power_Button, THE Rackwalk_Client SHALL show at the top of the tooltip of the VM_Server (hall-view Requirement 3, criterion 11) a line that names the VM and the action that a press takes, such as "Power on web-01", "Power off web-01", or "Open the front panel of web-01", together with the activity statement of Requirement 37, criterion 8 where it applies.
10. WHILE a VM_Server's Front_Panel is in Interactive_Mode, THE Rackwalk_Client SHALL place the Power_Button first among the Operation controls of the Front_Panel in the keyboard focus order (vm-operations Requirement 8, criterion 1), and take a press of Enter while the Power_Button has keyboard focus as criteria 3 to 5 take a pointer press within Interaction_Distance.
11. WHEN the Rackwalk_Client takes a press of the Power_Button, THE Rackwalk_Client SHALL announce through the Screen_Reader_Live_Region the action that the press took, such as that Power_On was requested, that the Confirmation_Dialog asks to confirm Power_Off, or that the Front_Panel opened, and show the progress and the result of a requested Operation in the Notification_Center as for the controls of the Front_Panel (vm-operations Requirement 5).
12. FOR ALL displayed states, the Ring_Form of the Power_Button of each VM_Server SHALL be the Ring_Form that Requirement 37, criterion 3 gives the VM's displayed Power_State and Activity_Values, so that the ring shows the Pending pulse exactly when vm-operations Requirement 5 makes the VM's displayed Power_State Pending (model-based property).
13. WHEN the Operation_Service accepts a Power_On or a Power_Off of a VM, whether requested through the Power_Button or the Front_Panel, THE Hall_Renderer SHALL show the Pending pulse on the VM's Power_Button within 500 milliseconds of acceptance in every Rackwalk_Client that views the VM's Data_Hall, and keep it while the Operation is Submitted or In_Progress, whatever the refreshes report (vm-operations Requirement 5, criteria 1 and 15).
14. WHILE the Confirmation_Dialog of a press is open, and after the Operation_Service refuses the request of a press, THE Hall_Renderer SHALL show on the Power_Button the Ring_Form of the Power_State that the provider last reported.
15. THE Hall_Renderer SHALL change the Ring_Form of a Power_Button from one Power_State to another only at a change of the VM's displayed Power_State, so that the Pending pulse ends when a full refresh, a Change_Event, or an on-demand read reports the expected resulting Power_State, or the Operation ends as Failed or Timed_Out and the ring returns to the Power_State that the provider last reported (vm-operations Requirement 5, criteria 4 and 8 to 10).
16. THE Rackwalk_Client SHALL provide no Power_Button on Host_Servers, Switch_Equipment, or Sealed_Units, and SHALL request through the Power_Button only Power_On and Power_Off, by the same request to the Operation_Service as the controls of the Front_Panel.

### Requirement 37: Power Symbols and Activity on the Power Button

**User Story:** As an Operator, I want the button to show the VM's power state by its symbol and its ring, and how busy a running VM is by the ring's brightness, so that I can read both from the aisle.

State is shown by shape and activity by brightness. The symbols come from the one table of Power_Indicator symbols that the face, the panels, the tooltips, and the Legend share: a triangle for Running, a square for Stopped, two bars for Suspended, a ring for Pending, and a question mark for Unknown (decisions items 71, 72, and 103).

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw on the cap of each Power_Button, inside the ring, the symbol of the VM's displayed Power_State from the table of Power_Indicator symbols that the Front_Panel, the panels, the tooltips, and the Legend share (hall-view Requirement 3, criterion 6).
2. THE Hall_Renderer SHALL draw the symbol at the height of Requirement 30, fade it to transparent as its height on screen falls from 7 to 4 pixels, and leave it out where its height on screen is under 4 pixels, as Requirement 9, criterion 5 does for a label.
3. THE Hall_Renderer SHALL draw the ring of each Power_Button in the Ring_Form Lit, at the brightness of the VM's Activity_Step of criterion 7, while the displayed Power_State is Running; Dim while it is Stopped, Suspended, or Unknown; and the Pending pulse of criterion 5 while it is Pending.
4. THE Hall_Renderer SHALL keep the size of the Power_Button of Requirement 30 at every distance, so that the Ring_Form carries the Power_State where the symbol is left out (decisions item 72).
5. WHILE the displayed Power_State is Pending and reduced motion is not requested, THE Hall_Renderer SHALL draw the ring in the Pending pulse: four brightness steps of 250 milliseconds each, Dim, between Dim and Lit, Lit at step 1, and between Dim and Lit again, repeated, and SHALL draw a frame for the pulse only at each step (Requirement 21, criterion 3).
6. WHERE reduced motion is requested, THE Hall_Renderer SHALL draw the Pending ring as a still ring of eight lit segments with gaps between them, at the brightness between Dim and Lit, which differs by shape from every other Ring_Form.
7. WHILE the VM's displayed Power_State is Running and the last successful read of the VM's Activity_Values is at most 3 times the Activity_Interval old, THE Hall_Renderer SHALL give the ring the brightness of the Activity_Step of the VM's stepped `cpuUtilization` (Requirement 26, criterion 10): step 1 for 0 to 30 percent, step 2 for 40 to 60 percent, and step 3 for 70 to 100 percent.
8. IF the VM's Cloud_Connection reads no Activity_Values, the VM reports no `cpuUtilization`, or the last successful read is older than 3 times the Activity_Interval (Requirement 26, criterion 18), THEN THE Hall_Renderer SHALL draw the ring of a Running VM at the brightness of step 1, and the tooltip of the Power_Button SHALL state that no activity is read or give the time of the last read.
9. THE Hall_Renderer SHALL change the brightness of a Lit ring only at a State_Sync update that changes the VM's Activity_Step or displayed Power_State, so that the steps need no frame of their own and no form for reduced motion.
10. THE Hall_Renderer SHALL draw the rings so that the relative luminance rises strictly from Dim to step 1, step 2, and step 3, with an On_Screen_Contrast of at least 1.25 between neighbouring steps and at least 1.4 between Dim and step 1 (Requirement 4, criterion 8; decisions item 103).
11. THE Hall_Renderer SHALL draw every Ring_Form in neutral colors of a CIELAB chroma of at most 4, each with a CIEDE2000 color difference of at least 20 from each Health_State color and a relative luminance lower than that of each Health_State color, without glow, so that a lit Status_LED stays brighter than every ring and keeps its On_Screen_Contrast of at least 3 (Requirement 7, criterion 3).
12. FOR ALL displayed states and Activity_Values, two VMs with the same displayed Power_State other than Running SHALL have the same Ring_Form, and the Ring_Form of a Running VM SHALL depend on its Activity_Step only (property).
13. THE Rackwalk_Client SHALL keep the CPU activity Quantity_Gauge of the compute-vm-server appearance (Requirement 26, criterion 17; decisions item 71).

### Requirement 38: Racks That Read as Solid

**User Story:** As an Operator, I want each Rack to look closed and each unit to look like a solid object that catches the light, so that the hall reads as real equipment and not as painted plates.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw a Rack_Core inside each Rack_Frame, across the width between the posts and the height of the Rack_Slots, from the front faces to the rear faces of the Rack's Equipment boxes and Blanking_Panels.
2. FOR ALL Data_Halls and camera poses, every ray from the camera that enters a Rack through the opening between its posts SHALL end at a part of that Rack, so that the gaps around the units show the Rack_Core and nothing behind the Rack (invariant).
3. THE Hall_Renderer SHALL draw the Rack_Core as Decoration darker than every Equipment face and every Blanking_Panel, and within the draw calls of the Rack_Frames, so that the Rack_Core adds no draw call (Requirement 1, criterion 8; Requirement 27, criterion 5).
4. WHEN a pointer pick meets a Rack_Core, THE Hall_Renderer SHALL end the pick at the Rack that holds the Rack_Core, which picks nothing and hides what lies behind the Rack (Requirement 1, criterion 6).
5. THE Rackwalk_Client SHALL paint relief into each Face_Design: a highlight along the upper edges of the ears, the handles, the bays, the ports, and the bezel, and a shadow under the ears and the handles and inside the bays and the ports.
6. THE Hall_Renderer SHALL add the Relief_Highlight to the bezels and the edges of each Face_Design, computed in the face shader from the positions of the Light_Fixtures and a normal map of the Face_Design, without shadow maps and without drawing the Racks or the Equipment more than once per frame (Requirement 6, criterion 8).
7. THE Hall_Renderer SHALL make the Relief_Highlight at each point of an edge strongest where the normal of the normal map at that point bisects the directions from the point to the camera and to a Light_Fixture, so that the highlight moves as the camera moves.
8. THE Hall_Renderer SHALL draw the Relief_Highlight at full strength up to 3 meters from the camera and fade it linearly to none at 6 meters, so that Requirement 9, criterion 10 holds with it (decisions item 104).
9. THE Hall_Renderer SHALL keep the On_Screen_Contrast of at least 3 of each Status_LED against the face around it with the Relief_Highlight added (Requirement 7, criterion 3), and SHALL leave the Relief_Highlight out while the Reduced_Detail_Mode is active (Requirement 6, criterion 9).

### Requirement 39: Rack Depth

**User Story:** As an Operator, I want Racks of a common real depth, so that the Rows stand closer and the hall is easier to walk.

No criterion of the other specs states the depth of a Rack; hall-view design choice 11 and hall-polish design choice 11 give 1.2 meters. Decisions item 93 recomputes what follows from the depth, and decisions item 111 what follows from the default aisle width of 2.0 meters.

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw each Rack 1.0 meter deep, 0.6 meters wide, and 2.0 meters tall.
2. THE Hall_Renderer SHALL use the default aisle width of 2.0 meters, with the minimum of 1.2 meters of hall-view Requirement 1, criterion 9, and keep the cross aisle width of 2.4 meters and the Block_Aisle width of 1.5 times the aisle width, so that each Row band along the hall is 1.0 meter deep, the pitch of the Rows on one side of one block is 1.0 meter plus the aisle width, 3.0 meters at the default, and a Block_Aisle is 3.0 meters wide at the default (decisions items 111 and 114).
3. THE Hall_Renderer SHALL fit within the 1.0-meter depth of each Rack the set-back Equipment boxes of Requirement 2, criterion 2, the Rack_Core of Requirement 38, and the rear fittings of Requirement 7, criterion 5.
4. THE Hall_Renderer SHALL draw each Cooling_Unit as deep across the Row as the Row's 1.0-meter band, and the Row sign of Requirement 9, criterion 4 on its 1.0-meter end face.
5. FOR ALL Layouts, Requirement 1, criterion 5, Requirement 2, criterion 13, Requirement 5, criterion 13, and Requirement 8, criterion 4 SHALL hold with the Racks of criterion 1 (invariant).
6. THE Hall_Renderer SHALL write each text of Requirement 28, criterion 12 within the strip of the Rack tops between the edge of the Cable_Tray and the front or rear edge of the Rack, 0.3 meters wide (decisions item 93).

### Requirement 40: Thirty Rack Slots in a VM Rack

**User Story:** As an Operator, I want VM_Servers taller than today, so that each VM's face has room for its name, its power button, and its marks.

Every VM still takes exactly one Rack_Slot, so no height of Equipment changes. A Rack_Slot of a VM_Rack of 30 Rack_Slots is 60 millimeters high and its VM_Server face 56 millimeters, in place of 45 and 41. At the scale target of Assumption 7, 20,000 VMs then take about 667 VM_Racks in place of 500 (decisions items 87 and 94).

#### Acceptance Criteria

1. THE Rackwalk_Backend SHALL use 30 as VM_Slots_Per_Rack where neither the Backend_Configuration nor the Layout_Definition of a Data_Hall sets it, and accept a set value from 1 to 48 (decisions item 87).
2. THE Rackwalk_Backend SHALL keep the defaults of 20 Rack_Slots for Host_Racks and 40 Rack_Slots for Network_Racks, Generic_Racks, and Storage_Racks (decisions item 75).
3. WHEN the Rackwalk_Backend first maps a Data_Hall after the Rack_Slot count of its VM_Racks changed, THE Layout_Mapper SHALL place again each VM_Server whose Rack_Slot lies above the new count by hall-model Requirement 3, criterion 23, skip and record each Layout_Definition entry above the new count by hall-model Requirement 3, criterion 31, and place again within their Racks the VM_Servers that keep their Racks by Requirement 24, criterion 5 (decisions item 74).
4. FOR ALL stored Layouts mapped at 40 Rack_Slots for each VM_Rack and mapped again at 30, in each VM_Rack whose Equipment items all have a height of 1 and no Layout_Definition entry places, the occupied Rack_Slots SHALL form one run of consecutive Rack_Slots whose middle lies within one Rack_Slot of the Rack's middle (property).
5. THE Client_Benchmark SHALL measure the `all` profile of Requirement 27, criterion 1 with VM_Slots_Per_Rack at 30, and report the count of Racks of each Rack_Kind with the frame rates.
6. WHILE showing a Data_Hall within the scale target with VM_Slots_Per_Rack at 30, THE Hall_Renderer SHALL meet Requirement 27, criteria 2 to 5.

### Requirement 41: The Zone Before the Row Number

**User Story:** As an Operator, I want signs and overlays to name the availability zone first and the Row number beside it, so that I can find my way by the zone, which is how I think about my cloud.

The Row and Rack identifiers, the Short_Row_Names, and the Short_Rack_Names stay as they are, because one Availability_Zone can hold several Rows and some Rows hold none (decisions item 105).

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL form the Zone_Label of an Availability_Zone whose name consists of ASCII digits only as the Region name, a space, the word "zone", a space, and the Availability_Zone's name, such as "westeurope zone 2", and the Zone_Label of every other Availability_Zone as its name.
2. IF the Zone_Label of a Row at an em height of 150 millimeters is wider than the Row sign plate less 20 millimeters at each side, THEN THE Hall_Renderer SHALL break the Zone_Label over two lines at the space or hyphen nearest its middle, or between the two code points nearest its middle where it holds neither, and draw each line at the largest em height up to 120 millimeters at which the line fits, and at least 90 millimeters (decisions item 68).
3. IF a line of criterion 2 does not fit the plate at an em height of 90 millimeters, THEN THE Hall_Renderer SHALL cut the line with an ellipsis at its start, so that the line keeps its end.
4. THE Hall_Renderer SHALL write on each aisle sign the Zone_Label of the Rows on both sides of the aisle once, on a line of its own at an em height of 70 millimeters below the line that states "Cold aisle" or "Hot aisle", and the Short_Row_Names of those Rows on a line below it at an em height of 70 millimeters, since both Rows of a Cold_Aisle or a Hot_Aisle lie in one block (Requirement 5, criteria 4 and 14).
5. IF the Zone_Label of an aisle sign is wider than the sign less 20 millimeters at each side at an em height of 70 millimeters, THEN THE Hall_Renderer SHALL draw it at the largest em height down to 50 millimeters at which it fits, and cut it with an ellipsis at its start where it does not fit at 50 millimeters.
6. THE Rackwalk_Client SHALL show the Zone_Label of each Row beside the Row's Short_Row_Name in the Position_Readout (Requirement 10, criterion 14) and in each per-item notification (Requirement 11, criterion 8).
7. THE Rackwalk_Client SHALL show the Zone_Label wherever a criterion of this spec shows the name of an Availability_Zone to a person, including the top cap of Requirement 4, criterion 10, the blocks of Requirement 10, criteria 14 and 19, the Legend of Requirement 12, criterion 2, the captions of Requirement 20, criterion 6, and the names of Requirement 28, criteria 4 and 12.
8. THE Rackwalk_Client SHALL show for a Row that holds no Availability_Zone the statement of hall-view Requirement 1, criterion 3 in place of a Zone_Label.
9. THE Rackwalk_Client SHALL take the Zone_Label from the Region names and Availability_Zone names of the displayed state, and SHALL leave the Row and Rack identifiers, the Short_Row_Names, the Short_Rack_Names, the Rack label of Requirement 9, criteria 2 and 3, the search, the stored Layout, and the Layout_Definition files as they are.

### Requirement 42: Highlights on the Camera Side

**User Story:** As an Operator, I want a selected unit outlined once, on the side I look at, with dashes only where something really hides it, so that the selection reads cleanly at every distance.

Before 2026-12-03 every highlight of an Equipment item outlined both faces, and the pass that redraws hidden parts in long dashes always found the rear outline hidden by the Rack, so every selected unit showed a dashed rectangle of its own back. The dashes were fixed in meters and fell under 3 pixels beyond about 10 meters (decisions items 106 and 110).

#### Acceptance Criteria

1. THE Hall_Renderer SHALL draw the Selected_Item highlight, each Association_Highlight, the highlight of each member of the Selected_Group_Entity, and the Health_Summary highlight of an Equipment item on the item's Camera_Side_Face only.
2. THE Hall_Renderer SHALL choose the Camera_Side_Face of each highlighted Equipment item from the camera's position at each frame, in the Overhead_View and at the Row ends as elsewhere.
3. THE Hall_Renderer SHALL draw the highlight of an Equipment item in its in-view form on the parts of its Camera_Side_Face outline that are in view, and as the See_Through_Outline on the parts that a part of the Data_Hall other than the item's own Rack hides, where the item's own Rack includes its Rack_Frame, its Rack_Core, its Blanking_Panels, and its other Equipment items (decisions item 73).
4. FOR ALL Data_Halls, camera poses, and highlighted Equipment items, the points of the highlight outline that the Hall_Renderer draws as the See_Through_Outline SHALL be exactly the points of the Camera_Side_Face outline that a part of the Data_Hall other than the item's own Rack hides from the camera, and the Hall_Renderer SHALL draw no highlight on the other face of the item, so that an Equipment item in plain view shows no dashed line (model-based property).
5. THE Hall_Renderer SHALL draw the See_Through_Outline of a highlighted Component or Link on every part of the Component or the Link that another part of the Data_Hall hides, including the parts of the Rack that holds the Component or that the Link passes, so that a Component on the rear stays shown through the Rack from the front aisle.
6. THE Hall_Renderer SHALL draw each dash and each gap of every highlight pattern at least 3 pixels long on screen, lengthening the whole pattern in proportion where its length in meters would give less (Requirement 8, criterion 10).
7. THE Hall_Renderer SHALL draw every highlight line at least 1.5 pixels wide on screen.
8. THE Hall_Renderer SHALL draw every highlight line from its coverage of each pixel, at the edge of the line, at the edge of its rim, at the ends of its dashes, and at its corners, with the lines of each corner joined without a notch and without an overlap, whether or not the Reduced_Detail_Mode is active (Requirement 9, criterion 9).
9. FOR ALL highlight styles, Requirement 10, criterion 4, Requirement 9, criterion 10, and Requirement 13, criterion 10 SHALL hold with the patterns of criteria 6 to 8 (invariant).

### Requirement 43: One Outline for Each Unit

**User Story:** As an Operator, I want one clear outline on a unit, and the keyboard focus ring only while I use the keyboard, so that a click does not leave three rings on the unit.

Before 2026-12-03 a clicked unit could carry the white Selected_Item highlight, the grey Hover_Outline 2.5 millimeters outside it, and the pale yellow Focus_Outline 20 millimeters outside it, because a click also moves keyboard focus to the clicked face (decisions items 76, 107, and 110).

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL set Keyboard_Focus_Visible when the User presses a key that moves keyboard focus in the Hall_View or acts on the item that has it, which are Tab, Shift with Tab, Enter, Space, the face-the-other-panel key, and the Focus_Switch_Key when it moves keyboard focus into the Hall_View, and SHALL clear Keyboard_Focus_Visible when the User presses a pointer button over the Hall_View.
2. THE Hall_Renderer SHALL draw on each Equipment item at most one of the following outlines: the heavier Selected_Item highlight of criterion 3 while the item is the Selected_Item and one of its faces has keyboard focus with Keyboard_Focus_Visible set; the Selected_Item highlight while the item is the Selected_Item otherwise, also under the pointer; the Focus_Outline while the item is not the Selected_Item and one of its faces has keyboard focus with Keyboard_Focus_Visible set, also under the pointer; and the Hover_Outline while the item is under the pointer and none of the other three applies.
3. THE Hall_Renderer SHALL draw the heavier Selected_Item highlight as the Selected_Item highlight with lines at least 5 pixels wide, in a form that Users can tell apart from every other highlight style without color perception (Requirement 10, criteria 3 and 4; decisions item 76).
4. WHEN the User clicks an Equipment face, THE Rackwalk_Client SHALL move keyboard focus to the clicked face, and THE Hall_Renderer SHALL draw the Focus_Outline or the heavier Selected_Item highlight at the next key of criterion 1.
5. THE Hall_Renderer SHALL draw each Association_Highlight, the highlight of each member of the Selected_Group_Entity, the Health_Summary highlight, and the Change_Pulse together with the outline of criterion 2, as before 2026-12-03 (decisions item 107).
6. FOR ALL states of the pointer, the keyboard focus, Keyboard_Focus_Visible, and the selection, each Equipment item SHALL carry at most one of the outlines of criterion 2, and the outline SHALL be the one that criterion 2 gives (model-based property).

### Requirement 44: A Hall That Fits What It Holds

**User Story:** As an Operator, I want the hall only as wide as its longest Row needs, with the room for more Racks marked on the floor, so that a small hall does not look empty.

Since the Zone_Blocks, each side of the cross aisle has been as wide as a Row of Racks_Per_Row Racks, 15.6 meters at the defaults, whatever the Rows hold (hall-view Requirement 11, criteria 20 to 22, and hall-view design choices 30 and 31). This requirement sizes each side for the longest Row, which needs the changes that decisions item 88 proposes for hall-view (decisions items 80, 81, and 108).

#### Acceptance Criteria

1. THE Hall_Renderer SHALL make each side of the cross aisle as wide across the hall as W Racks together with a Cooling_Unit and an end aisle of the aisle width, where W is the Rack count of the longest Row of the current Data_Hall rounded up to a multiple of 5, and at least 5 (decisions item 80).
2. THE Hall_Renderer SHALL place the inner end of each Row at the cross aisle, keep every Row on its side of the cross aisle, and keep each aisle at its width and reachable from the Hall_Entrance (hall-view Requirement 1, criterion 9, and Requirement 11, criteria 19 and 21).
3. FOR ALL Layouts of a Data_Hall with the same W, the cross aisle and the two side walls SHALL stand at the same positions across the hall (invariant).
4. FOR ALL Layouts and FOR ALL Racks added to a Row that leave W unchanged, the hall geometry with the added Rack SHALL differ from the hall geometry without it only at the outer end of that Row: the Row's footprint, its Cooling_Unit, its Row sign, the end of its Cable_Tray, the aisle signs and contact shadows at that end, and its outlines of Free_Rack_Positions (property).
5. THE Hall_Renderer SHALL mark on the floor, as Decoration, each Free_Rack_Position of each Row that holds Racks, from the outer face of the Row's Cooling_Unit outward, one outline of a Rack footprint for each position up to the lesser of W and the Racks_Per_Row in effect (decisions items 81 and 108).
6. THE Hall_Renderer SHALL draw each outline of a Free_Rack_Position from its coverage of each pixel, with an On_Screen_Contrast between 1.1 and 1.3 against the floor around it, in colors of Requirement 1, criterion 8, and without a tooltip, a highlight, keyboard focus, or a pointer pick (Requirement 1, criterion 6).
7. THE Hall_Renderer SHALL take the positions of the walls, the door, the Light_Fixtures, the Cable_Trays, the outlines of the blocks (Requirement 28, criterion 2), the Hall_Entrance, and the Benchmark_Walk from the hall geometry of criterion 1 (Requirement 1, criterion 4).
8. WHEN a State_Sync update changes W of the current Data_Hall, THE Navigation_Controller SHALL move the camera and each pose of the Viewpoint_History across the hall by the distance that the cross aisle moves, so that the camera keeps its place among the Racks, and then keep the Camera_Body (Requirement 45, criterion 1; decisions item 108).

### Requirement 45: A Click That Lands Well

**User Story:** As an Operator, I want a click on the floor to walk me to a sensible place at a sensible distance, and to see where I will land before I click, so that I never end with my eye in a Rack.

Before 2026-12-03 a click on the floor walked the camera to the exact point clicked, with its heading and pitch kept; the Walkable_Area reached the edge of every Rack, the camera saw from 0.05 meters, and a click on a Cooling_Unit walked to the floor behind it (decisions items 82 to 86, 109, and 110). The zoom of the wheel and of the zoom key changes the field of view only and stays as Requirement 15, criteria 6 and 7 state it.

#### Acceptance Criteria

1. WHILE the Overhead_View and the Arrival_Transition are inactive, THE Navigation_Controller SHALL keep the Camera_Body in every walk, turn, animated camera move, clamp, Guided_Walk, and View_Link pose, and in the pose after leaving the Overhead_View (decisions items 85 and 89).
2. THE Navigation_Controller SHALL let a click walk only to a floor point whose distance along the floor from the camera's floor position is at most 20 meters (decisions item 84).
3. THE Navigation_Controller SHALL count a floor point under the pointer only where the floor itself, with the marks drawn on it, is the first surface that the pointer ray meets, the marks being the tiles, the aisle tints and perforations, the Block_Marks, the Floor_Guide, the outlines of the Free_Rack_Positions, and the Landing_Mark.
4. IF the first surface that the pointer ray meets is Decoration other than the floor, a Rack_Frame, a Rack_Core, or a Blanking_Panel, or the clicked floor point lies farther than criterion 2 allows, THEN THE Navigation_Controller SHALL leave the camera where it is and add no pose to the Viewpoint_History, while a pick still passes through Decoration to a Hall_Item behind it (Requirement 1, criterion 6; decisions item 86).
5. THE Navigation_Controller SHALL end the walk of a click at the point nearest to the clicked floor point among the points of the Walkable_Area whose distance from every Rack footprint, every Cooling_Unit, and every wall is at least the lesser of 1.0 meter and half the width of the aisle in which the point lies, taking the wider of two aisles where they meet (decisions item 82).
6. THE Navigation_Controller SHALL end the walk of a click with the view level and the heading kept (decisions item 83).
7. WHILE the pointer rests on a floor point that a click would walk to and no pointer button is held, THE Hall_Renderer SHALL draw the Landing_Mark at the point where the walk would end, from the next frame, and remove it when the pointer leaves such a point.
8. THE Hall_Renderer SHALL give the Landing_Mark no tooltip, no highlight, no keyboard focus, and no pointer pick, draw it without animation where reduced motion is requested, and keep it while the Reduced_Detail_Mode is active.
9. FOR ALL Data_Halls, camera poses, and clicked floor points that criteria 2 and 3 let a click walk to, the pose at the end of the walk SHALL lie in the Walkable_Area, keep the distances of criterion 5 and the Camera_Body, be level with the heading kept, and be the pose that the Landing_Mark showed for that point (model-based property).
10. THE Navigation_Controller SHALL keep the camera's position unchanged at a change of the zoom of Requirement 15, criteria 6 and 7.

### Requirement 46: Legend, Performance, and the Reduced Detail Mode for the Additions of 2026-12-03

**User Story:** As an Operator on an ordinary laptop, I want the Legend to explain the new marks and the hall to stay smooth with them, so that the finished look costs me neither understanding nor frame rate.

Each effect of Requirements 29 to 45 has the treatment in the Reduced_Detail_Mode that the table below states, in addition to the table of Requirement 27. "Kept" means that the Reduced_Detail_Mode draws the effect as without the mode.

| Effect | Requirement | In the Reduced_Detail_Mode |
|---|---|---|
| Face_Designs: zones, gradient, painted relief, names | 29, 30, 38 | Kept |
| Lights and details of the Pattern_Zones of servers and Switches | 29, 32 | Drawn as the average tone of the Pattern_Zone |
| Flat patterns of the Sealed_Units | 33 | Kept |
| Switch variants for subnets and virtual networks | 34 | Kept, with their dashed details drawn as the average tone of the Pattern_Zone |
| Kind_Tags, Type_Codes, Type_Accents | 32, 35 | Kept |
| Text_Windows: cut, scroll, backlight | 31 | Kept |
| Power_Button: symbol, Ring_Forms, Activity_Steps, Pending pulse, press form | 36, 37 | Kept |
| Rack_Core | 38 | Kept |
| Relief_Highlight | 38 | Left out |
| Zone_Labels on signs and overlays | 41 | Kept |
| Highlights on the Camera_Side_Face, dashes in pixels, smooth lines, one outline for each unit | 42, 43 | Kept |
| Outlines of the Free_Rack_Positions | 44 | Kept |
| Landing_Mark | 45 | Kept |

#### Acceptance Criteria

1. THE Legend SHALL list, in addition to the entries of Requirement 12, criterion 2: each face marker in the form of Requirement 32 with its Pattern_Zone and its Kind_Tag; the ten flat patterns of Requirement 33 with the names of their Resource_Categories; the single and double borders of the Kind_Tag of Generic_Equipment and Storage_Equipment; the Switch variants of Requirement 34; the Power_State symbols on the cap of the Power_Button with the Ring_Forms and the three Activity_Steps; the Type_Accent palette with one line that says that one color means one provider type or one Name_Stem; the heavier Selected_Item highlight; the outline of a Free_Rack_Position; and the Landing_Mark (decisions items 78 and 79).
2. THE Legend SHALL draw each entry of criterion 1 from the same table entry from which the Hall_Renderer draws the cue, and list the Type_Code rule and the Type_Accent palette without listing each provider type (Requirement 12, criteria 4 and 5).
3. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL apply to each effect of Requirements 29 to 45 the treatment that the table of this requirement states.
4. WHILE showing a Data_Hall within the scale target on Reference_Hardware with every View_Layer on, every effect of this spec on, and every Rackwalk_Setting at its default, THE Hall_Renderer SHALL meet Requirement 27, criteria 2 to 5 with every effect of Requirements 29 to 45 drawn.
5. THE Client_Benchmark SHALL report, for the Data_Hall of Requirement 27, criterion 1, the average frame rate of the slowest 60 consecutive seconds of the Benchmark_Walk with each row of the table of this requirement turned off one at a time (Requirement 27, criterion 7).
6. WHILE a Power_Button shows the Pending pulse or a text of Requirement 31 scrolls, and no other input of Requirement 21, criterion 1 changes, THE Hall_Renderer SHALL draw a frame at each step of the pulse or the scroll and no frame between two steps, and SHALL count none of those seconds toward the low-frame-rate offer (Requirement 21, criteria 3 and 5).
