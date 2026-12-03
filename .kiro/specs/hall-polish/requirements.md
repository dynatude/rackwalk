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
- the performance budget and what the Reduced_Detail_Mode does with each new effect (Requirement 27).

This spec builds on hall-model (#[[file:.kiro/specs/hall-model/requirements.md]]), hall-view (#[[file:.kiro/specs/hall-view/requirements.md]]), access-and-audit (#[[file:.kiro/specs/access-and-audit/requirements.md]]), vm-operations (#[[file:.kiro/specs/vm-operations/requirements.md]]), administration (#[[file:.kiro/specs/administration/requirements.md]]), network-topology (#[[file:.kiro/specs/network-topology/requirements.md]]), and generic-resources (#[[file:.kiro/specs/generic-resources/requirements.md]]), all of which are implemented in `packages/`. The results of the rendering spike are in `.kiro/specs/hall-view/rendering-spike.md`. The product overview, the Extension model, the assumptions, and the shared glossary are in #[[file:.kiro/steering/rackwalk-product.md]].

### Measurement conventions

"Polished" cannot be tested, so every goal of this spec is a measurement. Unless a criterion names other conditions:

- A size in pixels is measured at the Reference_Resolution. One pixel then covers about 1.07 millimeters for each meter between the camera and the surface, so a feature of w millimeters at d meters is about 0.935 × w / d pixels wide.
- A contrast between two surfaces is the On_Screen_Contrast of their On_Screen_Colors at 3 meters from the camera under Base_Lighting, with the Reduced_Detail_Mode inactive and the Color_By_Mode None.
- Reduced motion is requested where the operating system or the User's Rackwalk_Settings request it (hall-view Requirement 9, criterion 5). Every new animation of this spec has a reduced-motion form.
- Every new effect of this spec has a stated treatment in the Reduced_Detail_Mode, which the table of Requirement 27 collects.

The marks to reach for the Rack contrasts are the ratios that the user measured in the spike: 1.35 between a Rack's front and side, 1.29 between a Rack's top and front, and 1.35 between a unit and the Rack frame.

### Zone_Blocks

hall-view Requirement 11 places the Rows of each Availability_Zone in a Zone_Block and the Rows that hold no Availability_Zone in the Regional_Block, with a Block_Aisle between each two neighbouring blocks and the cross aisle through every block. In this spec, the terms Zone_Block, Regional_Block, and Block_Aisle, the word block, the cross aisle, the near side and the far side of the cross aisle, along the hall, and across the hall have the meanings that the hall-view Introduction and glossary give them. Every criterion of this spec that names Rows, aisles, or the cross aisle applies to the geometry of hall-view Requirement 11. Requirement 28 states the marks of the blocks, Requirement 10, criteria 14, 19, and 20 state the block in the Position_Readout, and Requirement 5, criteria 2 to 4 and 14 keep the Block_Aisles out of the Cold_Aisles and Hot_Aisles (decisions items 53 to 62).

### Decoration does not look like data

Anything that the Hall_Renderer draws with no Inventory data, Layout data, or Health_State behind it is Decoration. Decoration stays visually quiet, cannot be selected, and never covers a Hall_Item (Requirement 1, criteria 6 to 8). The Cable_Trays and the Rack_Beacon masts are not Decoration, because hall-view requires them, and they recede by Requirement 7.

### Architecture rules

- The client core stays pure (hall-view design choice 3): the shading model, the geometry, the Floor_Guide, the Filter match, the View_Link codec, the Legend model, and the Middle_Out_Order are pure functions with no `three`, no DOM, and no clock.
- A look belongs to an Extension's client part (hall-view design choice 9): the Compute client part in `packages/client/src/extensions/compute/`, the Network client part in `packages/client/src/extensions/network/`, and the Generic client part in `packages/client/src/extensions/generic/`. A Rack_Kind's look in the hall is registered with the Rack_Kind's Overview_Map appearance, so no new appearance identifier is needed in any Extension_Declaration.
- Drawing, picking, Component positions, Link routes, highlights, and the camera poses that face a panel read one hall geometry, so they agree when units gain depth (Requirement 1, criteria 4 and 5).
- The browser talks only to the Rackwalk_Backend (Assumption 4): fonts, icons, and sounds are bundled at build time or generated in the browser (Requirement 1, criterion 1).

### Criteria in force

This spec keeps the criteria in force of hall-view Requirement 1, criteria 2 to 6, 10, and 11, Requirement 3, criteria 1 to 6, 17, and 18, Requirement 9, criteria 5 and 6, Requirement 10, and Requirement 11, of generic-resources Requirement 5, criterion 2, and of network-topology Requirement 10. Where a goal of this spec needs a criterion in force changed, the change is an item of `.kiro/specs/hall-polish/decisions.md` with the criterion cited, the proposed wording, and the reason: items 1 to 16. The user confirmed items 1 to 16 on 2026-11-30, and the criteria that items 1 to 15 cite carry the proposed wording in the other specs, so the criteria of this spec that the items name no longer wait. The sight-line argument for Rack_Beacons in the header of `packages/client/src/render-model/static-hall.ts` and hall-view design.md, Property 2, still hold with the changed Rack top (Requirement 2, criterion 13).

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

The Additions to Confirm of this spec, items 1 to 62, are in `.kiro/specs/hall-polish/decisions.md`. Items 1 to 16 change or clarify criteria in force, and the user confirmed them on 2026-11-30, with option B for item 12. Items 17 to 36 record choices made while writing these requirements. Items 37 to 39 record the research that the user asked for, with sources. Items 40 to 46 drop or defer parts of the request, with the reason for each. Item 47 lists the findings of the audit of the code that this spec adds to the request. Items 48 to 52 record problems in these requirements found while writing and reviewing `design.md`, and the user confirmed them on 2026-11-30, with option A for items 50 and 51: Requirement 4, criterion 4, Requirement 8, criterion 4, Requirement 14, criterion 2, and Requirement 26, criteria 11 and 12 carry their proposed wording, and Requirement 21, criterion 1 keeps its words with the reading of item 48. Items 1 to 52 were added on 2026-11-30. Items 53 to 62 record the hall-polish side of the Zone_Blocks of hall-view Requirement 11, which the user decided on 2026-12-02 (hall-view decisions item 52), and the details chosen without user input to state them as criteria; they were added on 2026-12-02. None of the items that needed the user's confirmation is open.

## Glossary

Shared terms are defined in #[[file:.kiro/steering/rackwalk-product.md]]. The terms below are new in this spec.

- **Activity_Interval**: A setting of each Cloud_Connection: the period between two reads of the Activity_Values of the Cloud_Connection, in seconds. 0 turns the reads off. Configurable for a Production_Adapter to 0 or from 300 to 3,600, default 0, and for the Simulated_Adapter to 0 or from 10 to 3,600, default 60.
- **Activity_Value**: A measured value of a VM, a Virtual_Interface, or a Network_Port that changes from minute to minute, such as the CPU utilization of a VM or the traffic of a Virtual_Interface, reported in steps (Requirement 26, criterion 10).
- **Ambient_Sound**: The quiet looping sound of a data hall that the Rackwalk_Client plays while the sound is on (Requirement 22).
- **Arrival_Card**: The card that the Rackwalk_Client shows over the Hall_View when the camera reaches the Hall_Entrance of a newly opened Data_Hall, naming the Data_Hall and the keys that move the camera.
- **Arrival_Transition**: The camera move from behind the door of a Data_Hall to the Hall_Entrance with which the Hall_Renderer opens the Data_Hall.
- **Base_Lighting**: The lighting of the Hall_View without the pools of light, the floor sheen, the contact shadows, the shadows between units, and the glow of Requirement 6, and without fog.
- **Blanking_Panel**: The Decoration that fills one empty Rack_Slot on the front and on the rear of a Rack.
- **Block_Mark**: The marks of one block on the floor of the Hall_View: the outline of the block and the names of the block written on the floor inside the outline (Requirement 28, criteria 1 to 5). A Block_Mark is not Decoration, because the Availability_Zones of the Layout stand behind it, and Requirement 28, criterion 9 gives it the treatment of Requirement 1, criteria 6 and 8.
- **Block_Tint**: The colors that the marks of one block take. For a Zone_Block, the colors whose CIELAB hue angle lies within 5 degrees of the hue angle of the tint that the Availability_Zone Color_By_Mode gives the block's Availability_Zone in the current Data_Hall (Requirement 4, criterion 12), at a CIELAB chroma of at least 4 and less than 12, the greatest chroma that Requirement 5, criterion 3 allows the Cold_Aisle and Hot_Aisle tints, at any lightness. For the Regional_Block, the neutral colors of a CIELAB chroma of at most 2 (decisions items 54 and 55).
- **Change_Pulse**: The short neutral-colored outline that the Hall_Renderer draws on an Equipment item whose Health_State or Power_State a State_Sync update changed.
- **Client_Benchmark**: The run-once client benchmark, `npm run bench:client` (`packages/backend/bench/client/benchmark-walk.walk.ts`), which walks the Benchmark_Walk in a browser against a Data_Hall at the scale target and reports the frame rate (hall-view design choice 26).
- **Cold_Aisle**: The aisle between two neighbouring Rows on one side of the cross aisle within one block that both face the aisle with their front faces, as the `face` of each Row's `AisleSegment` that is `front` states. The outer aisles, the end aisles, the cross aisle, and the Block_Aisles are no Cold_Aisle (decisions items 27 and 60).
- **Color_By_Mode**: A mode in which the Hall_Renderer colors the faces of Equipment items by a quantity or a category in place of the neutral face color: None, VM size, Host CPU load, Host memory load, Availability_Zone, or VM CPU activity.
- **Component_Area**: The area of an Equipment face in which the Hall_Renderer lays out the face's Components, left free of the face's furniture (hall-view design choice 4, `geometry/face-layout.ts`).
- **Console_Link**: The `https` address of a resource in the AWS console or the Azure portal that a Production_Adapter builds for an entity or a Component.
- **Cooling_Unit**: The Decoration that stands at the outer end of each Row: a cabinet as deep as the Row, no taller than a Rack.
- **Critical_Chime**: The short sound that the Rackwalk_Client plays for new Critical notifications while the sound is on (Requirement 22).
- **Decoration**: Everything that the Hall_Renderer draws with no Inventory data, Layout data, or Health_State behind it: the floor and its tiles, the walls, the ceiling, the door, the Light_Fixtures, the Cooling_Units, the Blanking_Panels, the power strips, and the cable managers.
- **Dimmed_Item**: A Hall_Item that the Hall_Renderer draws dimmed because the active Filter does not match it (Requirement 14).
- **Filter**: A set of chosen values of Equipment_Kind, Health_State, Power_State, Availability_Zone, provider type, and tags, through which the User dims the Equipment items that do not match (Requirement 14).
- **Floor_Guide**: The marks that the Hall_Renderer draws on the floor along the shortest path in the Walkable_Area from the camera to the panel of the Selected_Item.
- **Focus_Outline**: The outline that the Hall_Renderer draws on the Equipment face, Component, or Link that has keyboard focus in the Hall_View.
- **Guided_Walk**: The walk through the current Data_Hall along the Benchmark_Walk path, with captions, that the Rackwalk_Client offers for demos.
- **Hot_Aisle**: The aisle between two neighbouring Rows on one side of the cross aisle within one block that both face the aisle with their rear faces, as the `face` of each Row's `AisleSegment` that is `rear` states. The outer aisles, the end aisles, the cross aisle, and the Block_Aisles are no Hot_Aisle (decisions items 27 and 60).
- **Hover_Outline**: The outline that the Hall_Renderer draws on the Equipment face, Component, or Link under the pointer.
- **Legend**: The Overlay_Panel that explains every color, icon shape, pattern, marker, cue symbol, and highlight style that the Hall_Renderer draws (Requirement 12).
- **Light_Fixture**: The Decoration of a light strip above an aisle.
- **Middle_Out_Order**: For a Rack of N Rack_Slots and Equipment of height h Rack_Slots, the order of the possible first Rack_Slots s, from 1 to N − h + 1, by the distance between the middle of the run, s + (h − 1) / 2, and the middle of the Rack, (N + 1) / 2, nearest first, with the higher run first between two runs at the same distance. For N = 40 and h = 1 the order is 21, 20, 22, 19, 23, and so on.
- **Off_Screen_Cue**: The mark at the edge of the Hall_View that points toward an item of interest that lies outside the camera's field of view, such as the Selected_Item.
- **On_Screen_Color**: The sRGB color that the Hall_Renderer writes to the canvas for a point of a surface, before the multisample resolve, as a function of the surface, the orientation of the surface, the lighting, and the distance from the camera.
- **On_Screen_Contrast**: The contrast ratio of WCAG 2.1 between the relative luminances of two On_Screen_Colors.
- **Overhead_View**: A camera mode in which the camera looks down on the Data_Hall from above the Racks (Requirement 15).
- **Position_Readout**: The line of text over the Hall_View that names the Data_Hall, the block, and the place where the camera stands, such as the Row and the Cold_Aisle or Hot_Aisle, or the Block_Aisle with the two blocks that it lies between.
- **Quantity_Gauge**: A bar or a row of pips on an Equipment face whose length shows a quantity, such as the vCPU count of a VM or the CPU utilization of a Host.
- **Rack_Frame**: The parts of a Rack that are not Rack_Slots: the two side panels, the front and rear posts, the top cap, and the plinth.
- **Rack_Look**: The look of the Racks of one Rack_Kind in the Hall_View: a frame tint and a top-cap band. A Rack_Look is part of the Overview_Map appearance of the Rack_Kind in the Extension's client part.
- **Reference_Resolution**: A drawing buffer of 1920×1080 pixels with a vertical field of view of 60 degrees.
- **Resource_Category**: One of the groups compute, storage, database, network, security and identity, containers, messaging and integration, analytics, management, and other, to which the Generic client part maps each provider type of a Generic_Resource.
- **Resource_Category_Icon**: The icon of a Resource_Category, drawn for Rackwalk.
- **See_Through_Outline**: The outline that the Hall_Renderer draws on the parts of a highlighted Hall_Item that other parts of the Data_Hall hide from the camera.
- **Settings_Panel**: The Overlay_Panel in which the User changes the Rackwalk_Settings (Requirement 17).
- **Short_Rack_Name**: The part of a Rack identifier after the identifier of the Rack's Data_Hall and the separator that follows it, such as `row-2/rack-12` for `sim-private:sim-region-1/row-2/rack-12`, or the whole Rack identifier where it does not begin with the identifier of its Data_Hall.
- **Short_Row_Name**: The part of a Row identifier after the identifier of the Row's Data_Hall and the separator that follows it, such as `row-2`, or the whole Row identifier where it does not begin with the identifier of its Data_Hall.
- **Start_View**: What the Hall_View area shows while no Data_Hall is open (Requirement 10, criterion 10).
- **View_Link**: The page address whose query names a Data_Hall, a camera pose, and the Selected_Item or Selected_Group_Entity, so that opening the address shows the same view (Requirement 18).
- **Viewpoint_History**: The list of the most recent camera poses before the camera moves of Requirement 15, criterion 11, to which the Back key returns.

## Requirements

### Requirement 1: Measurements, Assets, Looks, and Decoration

**User Story:** As a developer of Rackwalk, I want every visual goal measured, every look kept in its Extension's client part, and Decoration kept apart from data, so that polish can be tested and Extensions stay pluggable.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL take every font, icon, image, and sound that the Hall_View uses from the Rackwalk build, served by the Rackwalk_Backend, or generate the font, icon, image, or sound in the browser, and SHALL request nothing from another origin.
2. THE Hall_Renderer SHALL take the look of each Equipment_Kind, Component_Kind, Link_Kind, and Rack_Kind, including every look that this spec adds, from the appearance that the client part of the kind's Extension registers under the kind's appearance identifier, or from the plain fallback where that client part registers none (hall-view Requirement 1, criteria 10 and 11).
3. THE Hall_Renderer SHALL choose no look by comparing a kind name with a fixed name, except for the VM_Marker that hall-view Requirement 1, criterion 4 puts on every VM_Server.
4. THE Hall_Renderer SHALL take the drawn boxes and faces of Equipment, the positions of Components, the routes of Links, the picking of Hall_Items, the highlight outlines, and the camera poses that face a Front_Panel or a Rear_Panel from one hall geometry.
5. FOR ALL Data_Halls, the centre of each drawn Equipment face SHALL pick that Equipment item, each Component position SHALL lie on its Equipment face within the face's Component_Area, and each Link route SHALL begin and end at the positions of the two Components that the Link connects (agreement property).
6. THE Hall_Renderer SHALL give Decoration no tooltip, no highlight, no keyboard focus, and no pointer pick, and SHALL pass a pointer pick through Decoration to the Hall_Item or the floor point behind the Decoration.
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
4. THE Rackwalk_Client SHALL provide the generic-unit appearance as a face without a bezel, handles, vents, or drive bays: a flat tray with a centred badge that holds the Resource_Category_Icon of the Generic_Resource's provider type and the provider type label (generic-resources Requirement 5, criterion 2).
5. THE Rackwalk_Client SHALL provide the generic-unit appearance with a disk-shelf variant, a row of vertical drive-sled outlines beside the badge, for each Generic_Resource whose provider type is `s3:bucket`, `ec2:volume`, `elasticfilesystem:file-system`, `Microsoft.Storage/storageAccounts`, or `Microsoft.Compute/disks`, compared without regard to letter case.
6. THE Rackwalk_Client SHALL provide with the generic-unit appearance a mapping from provider types to Resource_Categories, and SHALL put each provider type that the mapping does not name in the Resource_Category other.
7. THE Rackwalk_Client SHALL draw each Resource_Category_Icon from icons drawn for Rackwalk, and SHALL use no icon of the AWS Architecture Icons or of the Azure architecture icons (decisions item 39).
8. FOR ALL pairs of the appearances of criteria 1 to 5, the two appearances SHALL differ in at least one shape feature that is at least 20 millimeters wide and that differs from the face around the feature by an On_Screen_Contrast of at least 1.2, so that the difference shows without color perception at 6 meters, about 3 pixels (invariant).
9. THE Hall_Renderer SHALL draw every shape feature of an Equipment item within the box of the Equipment item (Requirement 2, criterion 2), so that no shape needs more Rack_Slots than the height of the Equipment_Kind.
10. THE Hall_Renderer SHALL reserve each shape feature of a face from the face's Component_Area, so that no Component marker or label covers a shape feature (hall-view design choice 4).
11. WHILE the Reduced_Detail_Mode is active, THE Hall_Renderer SHALL draw the Equipment faces without the vent slots, drive-bay outlines, port outlines, and drive-sled outlines, and SHALL keep the bezel, the handles, the badge, the Status_LED, the face markers, and the Quantity_Gauges.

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
4. THE Hall_Renderer SHALL hang an aisle sign above each end of each Cold_Aisle and each Hot_Aisle, and no aisle sign above a Block_Aisle, with the lower edge of each aisle sign at least 2.7 meters above the floor, naming the Short_Row_Names of the Rows on both sides of the aisle and stating "Cold aisle" or "Hot aisle".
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
4. THE Hall_Renderer SHALL draw each Row sign with the Short_Row_Name at an em height of at least 150 millimeters and the Availability_Zone line at an em height of at least 80 millimeters, on a sign plate at least 1.0 meter wide (decisions item 2).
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

1. WHEN the pointer moves onto an Equipment item, a Component, or a Link that the Hall_Renderer draws, THE Hall_Renderer SHALL draw the Hover_Outline on that Hall_Item in the next frame, in addition to the tooltip of hall-view Requirement 3, criteria 11, 20, and 21.
2. WHILE an Equipment face, a Component, or a Link has keyboard focus in the Hall_View, THE Hall_Renderer SHALL draw the Focus_Outline on that face, Component, or Link.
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
14. WHILE a Data_Hall is open, THE Rackwalk_Client SHALL show the Position_Readout with the Region name, the block in which the camera stands, named by the name of its Availability_Zone for a Zone_Block and by the statement of hall-view Requirement 1, criterion 3 for the Regional_Block, and the place where the camera stands (the Short_Row_Names of the Rows beside the camera, and whether the camera stands in a Cold_Aisle, a Hot_Aisle, an outer aisle, an end aisle, the cross aisle, or a Block_Aisle), updated within 250 milliseconds of each camera move.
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
8. THE Rackwalk_Client SHALL show in each per-item Critical notification the Health_State badge, the kind and name of the entity, the Short_Row_Name, the Short_Rack_Name, and the Rack_Slot of the Equipment item, the plain reason of criterion 10, and the time since the notification arrived, with the entity name cut with an ellipsis where it would take more than one line.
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
9. THE Hall_Renderer SHALL draw the See_Through_Outline on the parts of the Selected_Item, of each Associated_Item, and of each member of the Selected_Group_Entity that lie inside the camera's field of view and are hidden behind other parts of the Data_Hall (decisions item 7).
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
10. WHEN the User clicks the primary pointer button on a floor point of the Walkable_Area under which no Hall_Item lies, THE Navigation_Controller SHALL move the camera to that point along the shortest path in the Walkable_Area.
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
5. WHEN the Rackwalk_Backend first maps a Data_Hall whose stored Layout the Layout_Mapper placed before the Middle_Out_Order, THE Layout_Mapper SHALL place again, within each Rack, the Equipment items that no Layout_Definition entry places, one by one in the order of their previous first Rack_Slots, each in the free run that comes first in the Middle_Out_Order, keep every Equipment item in its Rack and every Rack in its Row and position, and record the re-placement for Administrators (decisions item 12).
6. THE Layout_Mapper SHALL make the re-placement of criterion 5 at most once for each Data_Hall, and keep hall-model Requirement 3, criterion 12 in every later mapping.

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
7. WHILE the camera stands in the pose of the Hall_Entrance at the default aisle width of 3.0 meters and the field of view of 60 degrees, THE Hall_Renderer SHALL show the name of criterion 4 in the cross aisle of the block nearest the Hall_Entrance wholly inside the camera's field of view, at an em height on screen of at least 7 pixels.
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
