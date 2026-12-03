# Design Document: hall-view

## Overview

hall-view is the Rackwalk_Client: the browser application that draws each Data_Hall in 3D, lets Users walk the front and rear aisles, reads health at a glance, inspects Equipment and Components through read-only Front_Panels and Rear_Panels, selects Hall_Items and Group_Entities, and keeps everything current from the backend's State_Sync. It is the second Rackwalk spec and the first code in `packages/client` (`@rackwalk/client`). It consumes the hall data that hall-model defined and that `@rackwalk/contract` types (hall-view Dependencies, items 1 to 11), unchanged, and never redefines those types or wire messages.

This spec needs a small number of additive backend and contract changes, collected in "Backend and contract changes this spec requires" at the end of the Architecture section. They are: moving search ordering and paging to the search route (so a short term at the scale target returns the first 100 results and a count within one second, which the client cannot do from a full response, decisions item 31), and serving the built client assets from the Rackwalk_Backend. hall-view adds no new Inventory, Layout, or Health behaviour. The zone blocks of Requirement 11 need one more value, the Racks_Per_Row in effect for each Data_Hall, which hall-model adds to the hall data (hall-model design choice 18: `LayoutAndState.racksPerRow` and the `{ change: "racks-per-row" }` HallChange; hall-model task 20.2 stores it as `DisplayedState.racksPerRow`), so hall-view adds no contract change of its own for it.

The design rests on five ideas:

1. **A pure client core, an impure shell.** The selection and association resolution, the Health_Summary counting and highlight, the Critical notification grouping, the navigation math (walkable clamping, panel facing, Next_Issue ordering), the hall geometry (Rows and Racks to world coordinates), the draw-set decisions (Component_Draw_Distance and view culling), the picking math, the staleness check, and the low-frame-rate detector are pure functions of their inputs, with no WebGL, DOM, socket, or clock. The State_Sync client reducer is the one exception: it is deterministic and does no I/O, but it mutates the displayed state it is given (design choice 25). This makes the model-based properties that `requirements.md` states (Requirement 5, criteria 15, 16, 33, 34; Requirement 10, criteria 20, 21, 22) and the reducer, counting, clamping, and detector properties directly testable with fast-check, and it keeps per-frame work small because the renderer reads a prepared scene rather than deriving it.

2. **One displayed state, advanced in place, with a change set.** The client holds a `DisplayedState` per open Data_Hall: the Layout, the entities, Components, Links, pair relationships, group-membership indices, and Health_States, as the wire carries them, in keyed maps with incrementally maintained indices. It is built from the HTTP Layout-and-state response and then advanced in place by State_Sync `hall` parts through a reducer that applies the contract's fixed change order to the state and returns a change set naming exactly the Racks, Equipment, Components, Links, relationships, and memberships it touched. The renderer rebuilds only the affected instance buffers, and the overlays update only the affected signals, so a 1,000-change update costs work proportional to the changes, not to the 130,000-item Data_Hall (Requirement 8, criterion 3). Every change replaces a keyed record whole or removes it, which makes the ack-time replay safe.

3. **Appearances by identifier, with a plain-unit fallback.** The renderer holds an appearance registry keyed by the appearance identifiers that Extension_Declarations carry (`appearanceId`, `overviewAppearanceId`, hall-model Requirement 8, criterion 23). A kind whose appearance the registry provides is drawn in that appearance; one whose appearance it does not provide is drawn as a plain unit, plain marker, plain line, or labelled Overview_Map cell (Requirement 1, criteria 10, 11; Requirement 3, criteria 10, 19; Requirement 10, criteria 2, 3, 9, 10). The Compute_Extension's appearances (`compute-host-server`, `compute-vm-server`, `compute-host-rack`, `compute-vm-rack`, from `packages/backend/src/extensions/compute.ts`) are registered by the client's Compute client part; later Extension packages register theirs.

4. **The renderer draws only what the camera's view can show.** The rendering spike (`.kiro/specs/hall-view/rendering-spike.md`) met the frame-rate bounds only while it skipped Racks outside the camera's view and rear-face Components turned away from it, and the requirements define drawing by what the camera's view can show (Introduction; Requirement 10, criteria 20, 21; decisions items 35, 36). The renderer culls per frame against the view frustum and against rear-face orientation, which may work per Rack and conservatively because what lies outside the view or behind the opaque Rack body does not appear anyway, while the Component_Draw_Distance test and the View_Layer test are exact per Component. Occlusion between drawn things is left to the GPU depth test.

5. **Overlays as a small DOM layer.** The Overlay_Panels and the Interactive_Mode panel content are plain DOM over the WebGL canvas, built with Preact 11. Their text sits on opaque panel and tooltip backgrounds, so its contrast (Requirement 9, criterion 6) does not depend on the 3D scene behind it, and they take part in the keyboard focus model (Requirement 9). The 3D canvas and the DOM overlays share one `UiState` of reactive signals.

The zone blocks of Requirement 11 (revision of 2026-12-02, decisions items 43 to 53) follow the first idea. A pure `assignBlocks` orders the Rows of a Data_Hall into Zone_Blocks and the Regional_Block, and `placeHall` lays the blocks along the hall with Block_Aisles between them, each Row on a side of the cross aisle and in a facing that depend only on its order within its block, and each side as wide as Racks_Per_Row allows. The stored Layout is not changed: the blocks exist only in the hall geometry (design choices 11 and 29 to 31).

### Scope and non-goals

In scope: everything in `requirements.md` Requirements 1 to 11.

Out of scope here (owned by other specs, per the Requirements Introduction): the Inventory, Layout, Health model, and the backend side of live updates (hall-model); sign-in, Sessions, Roles, Cloud_Identities, and the Audit_Log (access-and-audit); all Operations and the Operation controls on panels (vm-operations); Cloud_Connection management, the Production_Adapters, and Layout_Definition and Topology_Definition files (administration); the 2D Fallback_View and the low-frame-rate offer of it (fallback-view); and the concrete Network_Extension and Generic_Extension declarations (network-topology, generic-resources). hall-view draws and searches those Extensions' kinds through the generic criteria, so they need no change here. For the zone blocks, hall-polish draws the Block_Marks on the floor, the Block_Tints, the block names on the Rack tops and the dimmed Links of the Overhead_View (hall-polish Requirement 28), the block in the Position_Readout (hall-polish Requirement 10, criteria 14, 19, and 20), the Light_Fixtures over the Block_Aisles (hall-polish Requirement 6, criterion 1), and the Block_Aisles left out of the Cold_Aisles and Hot_Aisles (hall-polish Requirement 5, criteria 2 to 4 and 14). This design gives hall-polish the geometry that those criteria read ("Hall geometry interfaces for hall-polish" below) and leaves the drawing to it.

The client stores the Rackwalk_Settings in the browser (`localStorage`) for now; access-and-audit moves them to the Rackwalk_Backend so they follow a User between browsers (decisions item 38). Front_Panels and Rear_Panels are read-only in this spec; vm-operations adds Operation controls.

## Architecture

### Package and process shape

`@rackwalk/client` is a browser bundle, built and served in development by Vite 8 (its Rolldown bundler and Oxc transformer) and built for production to static assets that the Rackwalk_Backend serves. It depends on `@rackwalk/contract` for the wire types and constants, on `three` for 3D, and on `preact` and `@preact/signals` for the overlays. It makes no cloud calls and holds no credentials (Assumption 4); it talks only to the Rackwalk_Backend over the HTTP routes and the WebSocket path that the contract names (`HALL_DATA_ROUTES`, `STATE_SYNC_PATH`).

```mermaid
flowchart TB
  subgraph Backend[Rackwalk_Backend - hall-model]
    HTTP[HTTP hall data + search ordering/paging]
    WS[State_Sync WebSocket]
    STATIC[static client assets - new]
  end

  subgraph Client[Rackwalk_Client - this spec]
    BC[BackendClient transport]
    RED[State_Sync client reducer - deterministic, mutates state, returns change set]
    DS[(DisplayedState per open Data_Hall)]
    SEL[Selection + associations - pure]
    GEO[Hall geometry - pure]
    CULL[Draw-set culling - pure]
    NAV[Navigation + picking - pure math]
    HS[Health summary + notifications + next issue - pure]
    STALE[Staleness + FPS detector - pure]
    R3D[Hall_Renderer - three.js]
    OV[Overlays + panels - Preact]
    A11Y[Focus + live region + reduced motion]
    SET[(Rackwalk_Settings - localStorage)]
  end

  STATIC --> Client
  BC -->|GET list, layout+state, search page| HTTP
  BC <-->|open msg, ack, updates| WS
  BC --> RED --> DS
  DS --> SEL
  DS --> GEO --> CULL
  DS --> HS
  DS --> R3D
  GEO --> CULL --> R3D
  GEO --> NAV --> R3D
  SEL --> R3D
  SEL --> OV
  HS --> OV
  STALE --> OV
  OV <--> A11Y
  SET --> OV
  SET --> R3D
```

### Startup and open flow

The client opens the socket before it fetches the Data_Hall list, so that a `data-hall-list` part sent between the two is not lost (review A6). The backend registers a socket on connection and answers each `OpenDataHallsMessage` with one `OpenDataHallsAck`, in order, after registration (`state-sync-socket.ts`). The client uses the ack as the point from which its buffered parts apply.

Startup:

1. Open the State_Sync socket.
2. Send an `OpenDataHallsMessage` with an empty open set (nothing is open yet). Buffer every `StateSyncUpdate` received from now on.
3. Wait for that message's `OpenDataHallsAck`.
4. Fetch the Data_Hall list over HTTP, then apply the `data-hall-list` parts of the buffered updates, in receipt order, onto the response. Show the Hall_Selector and apply the stored View_Layer settings (Requirement 10, criterion 15).

Opening one Data_Hall from the Hall_Selector:

5. Send an `OpenDataHallsMessage` with the whole current open set (design choice 7). Buffer updates.
6. Wait for that message's ack.
7. Fetch the Data_Hall's Layout and state, build the `DisplayedState`, replay the buffered `hall` parts for that Data_Hall, and place the camera at the Hall_Entrance.

Acks arrive one per message in order, so the client matches each ack to the message that caused it with a FIFO queue of pending opens. Rapid hall switching cannot apply a stale fetch, because the client discards a fetched Layout and state whose Data_Hall is no longer the current one by the time the response arrives.

```mermaid
sequenceDiagram
  participant U as User
  participant C as Rackwalk_Client
  participant B as Rackwalk_Backend
  C->>B: open WebSocket (STATE_SYNC_PATH)
  C->>B: OpenDataHallsMessage([])
  Note over C: buffers updates from now on
  B-->>C: OpenDataHallsAck([])
  C->>B: GET data-hall list (+ public declarations)
  B-->>C: DataHallListResponse
  C->>C: apply buffered data-hall-list parts; apply View_Layer settings; show Hall_Selector
  U->>C: open a Data_Hall
  C->>B: OpenDataHallsMessage(open set)
  B-->>C: OpenDataHallsAck(open set)
  C->>B: GET layout+state of the Data_Hall
  B-->>C: LayoutAndState
  C->>C: build DisplayedState, replay buffered hall parts, place camera at Hall_Entrance
  loop while open
    B-->>C: StateSyncUpdate (projected to this client)
    C->>C: reduce into DisplayedState with a change set; renderer and overlays reflect it
  end
```

### Reconnection order

On a lost socket the client shows the Disconnected_Banner and reconnects with the backoff below. On reconnect it repeats the open handshake with the current open set, waits for the ack, reloads the Data_Hall list and applies the buffered `data-hall-list` parts, and then, if the current Data_Hall is still listed, reloads its Layout and state and replays the buffered `hall` parts. Only then does it remove the Disconnected_Banner (Requirement 6, criterion 7; decisions items 7, 9). If the reloaded list no longer holds the current Data_Hall, the client skips the Layout-and-state reload and closes that Data_Hall (Requirement 6, criterion 11; decisions item 9). The reducer replaces the displayed state wholesale from the reloaded response, so a reconnection never leaves stale fragments. access-and-audit later overrides this with sign-in redirection when a Session ends.

The backoff is pure: `nextBackoff(attempt)` with a base of 500 ms, a factor of 2, and a cap of 30,000 ms, so the delays are 500, 1000, 2000, 4000, ... capped at 30000. Full jitter multiplies each delay by a random factor in the half-open interval from 0 to 1, which keeps the cap. The attempt counter resets to 0 on a successful open (the ack of step 6 above). The random factor is injected, so the schedule is testable without the cap being exceeded.

### The frame loop and the state flow

Two loops run. The **state flow** is event-driven: each HTTP response builds a `DisplayedState`, and each State_Sync update advances it in place through the reducer, which returns a change set; the renderer marks the named instance buffers dirty, and the overlays update the named signals. The **frame loop** runs on `requestAnimationFrame`: it reads input, advances the camera (Navigation_Controller), recomputes the draw set from the camera and the `DisplayedState` through the pure culling functions, and submits it to three.js. Front_Panels, Rear_Panels, and Overlay_Panels read the same `DisplayedState`, so a State_Sync update updates a panel in Interactive_Mode without a reload (Requirement 4, criterion 8; Requirement 6, criterion 1).

### Design decisions

These numbered choices are the points that `requirements.md` and `decisions.md` left to design. Later specs (fallback-view, network-topology, vm-operations) may cite them as "hall-view design.md, design choice N". Numbers 1 to 10 are stable; later numbers are new in this revision.

1. **UI framework and state.** Overlays and panels are Preact 11 components; reactive state is `@preact/signals`. The 3D view is one `<canvas>` that the Hall_Renderer owns, not Preact. Rationale: the overlays are stateful DOM that benefit from a view library, while the hall is GPU-drawn; one reactive store keeps them consistent without a virtual DOM over 22,000 Servers.

2. **3D renderer: three.js, WebGL 2.** The Hall_Renderer uses three.js `WebGLRenderer` on a WebGL 2 context (which Assumption 5 requires) with instanced meshes for Equipment, Status_LEDs, VM_Markers, Rack_Beacons, and Components, line and ribbon geometry for Links, and a signed-distance-field glyph atlas for labels (`@mapbox/tiny-sdf` generates the atlas once at load). three.js documents `WebGPURenderer` as its modern renderer with a WebGL 2 fallback; this design keeps `WebGLRenderer` because the rendering spike measured the WebGL 2 path and met the bounds there, and no criterion requires WebGPU. three.js carries the WebGL state management, frustum math, and instancing that the spike wrote by hand, so the spike's findings (instanced draws, per-Rack streaming, atlas text, cull by view) carry over.

3. **The client core is pure and deterministic.** Selection, associations, geometry, culling, navigation, picking, counting, notifications, staleness, and the frame-rate detector are pure functions in `src/` modules with no `three`, no DOM, and no `vitest` or `fast-check` import (so they compile into the production bundle and pass `noUndeclaredDependencies`). The State_Sync client reducer lives under the same import rules and is the one deterministic, mutating exception in the client core: `applyHallPart` changes the `DisplayedState` it is given and does no I/O (design choice 25). This realises the model-based and round-trip properties directly.

4. **Hall geometry is a pure function of the Layout and the options.** `placeHall(dataHall, options)` maps each Row and Rack to world coordinates. Because the geometry is a function of the Layout and the options alone, a State_Sync Layout change re-places only the changed Rows and Racks, and the camera is re-clamped into the Walkable_Area (Requirement 6, criterion 9). The options carry the Racks_Per_Row in effect for the Data_Hall (design choice 31). The concrete dimensions and arrangement are design choices 11, 29, and 30. (bugfix `component-labels-and-marker-overlap`) The options can carry a face furniture table (`GeometryOptions.faceFurniture`), and the Components of each Equipment face fill that face's Component area from `geometry/face-layout.ts`: the widest u-interval inside the edge margins (`EDGE_MARGIN`, 12 mm) that no face furniture uses, each furniture piece widened by `COMPONENT_CLEARANCE` (6 mm), by `COMPONENT_GRID_HEIGHT_SHARE` (0.8) of the face height. `componentArea`, `cellPoint`, `cellRect`, and `cellAt` in `geometry/component-position.ts` lay the Component grid over that area, with `componentGrid` using the area's aspect, and `componentPosition` is the one source that the draw set, picking, highlights, Link routes, and tooltips read. The Hall_Renderer places the hall with the same table that the Component layer draws with, measured from the glyph atlas, and re-places a hall's geometry when the declarations change. Without a table, the default table (`DEFAULT_FACE_FURNITURE`) reserves only the Compute furniture of design choice 14.

5. **The draw set is computed by pure predicates, culled per frame.** `visibleComponents(state, geom, cam, settings)` and `visibleLinks(state, geom, cam, settings)` return the Component and Link keys the renderer submits. Frustum containment and the rear-face orientation test may be conservative and work per Rack, because a Rack outside the view or a rear face turned away does not appear. The Component_Draw_Distance test and the View_Layer test are exact per Component: the distance from the camera to each Component is compared to the effective Component_Draw_Distance, realised as a per-instance distance test in the vertex shader so a Component beyond the distance never appears (Requirement 10, criterion 20). Occlusion between drawn things is the GPU depth test. `visibleLinks` applies no distance test (Requirement 10, criterion 6). (bugfix `component-labels-and-marker-overlap`) `visibleComponents` takes each Component's position from the Component area of its face (design choice 4) through `componentArea` and `cellPoint`, so the draw set, the picking of `pickComponent`, and the drawn markers agree.

6. **Reduced_Detail_Mode is a render setting, not a state change.** It shortens the effective Component_Draw_Distance and draws Links as simple lines without changing the stored Component_Draw_Distance (Requirement 10, criterion 9; decisions item 23). Only the User turns it on or off, and the choice is stored and applies to every Data_Hall (Requirement 8, criteria 5 to 7). The concrete reductions are design choice 16.

7. **One WebSocket, buffered open.** The client keeps one State_Sync socket and reports its whole open set in each `OpenDataHallsMessage` (not a delta), so switching to the Fallback_View keeps a Data_Hall open (decisions item 10; fallback-view Requirement 3, criterion 2). It opens the socket first, acks gate the fetches, and buffered parts replay onto each fetched response (startup and reconnection flows above).

8. **Rackwalk_Settings in the browser.** Until access-and-audit, the settings live in `localStorage` under one versioned key, behind a `Settings` interface that access-and-audit replaces with a backend-backed store (decisions item 38). The ranges are design choice 27.

9. **The Compute client part lives in the client package.** The Compute_Extension's backend module is `packages/backend/src/extensions/compute.ts`, so it has no `extension-compute` package of its own. Its client part (the `compute-*` appearances and the VM_Marker) lives in `packages/client/src/extensions/compute/`, mirroring the `extension-<name>/src/client/` layout that the steering fixes for other Extensions. A future Extension ships its client part in its own package, and the client loads it through the same appearance-registry interface.

10. **Keyboard focus model.** The client holds one focus manager. The Focus_Switch_Key (default F6, configurable) toggles focus between the Hall_View and the Overlay_Panels and restores the last focused Hall_View target on return (Requirement 9, criteria 7, 8). The Interactive_Mode panel DOM belongs to the Hall_View focus region, not to the Overlay_Panels, so the Focus_Switch_Key leaves a panel the User is reading. The full keyboard map is design choice 13. No Overlay_Panel or Hall_View interaction traps focus (Requirement 9, criterion 10).

11. **Concrete hall geometry.** At real-world scale a Rack is 0.6 m wide, 1.2 m deep, and 2.0 m tall; the Rack body is opaque, which the per-Rack cull relies on. A Rack has `slotCount` Rack_Slots (`layout.ts`), so one Rack_Slot is `2.0 / slotCount` m tall and an Equipment item of height `h` occupies `h` consecutive slots. A Data_Hall has one cross aisle, 2.4 m wide (`DEFAULT_GEOMETRY_OPTIONS.crossAisleWidth`), that runs along the hall (the z axis) from the wall behind the Hall_Entrance to the far wall, with a near side at the smaller x and a far side at the larger x. Rows run across the hall, along the x axis. Before the revision of 2026-12-02, `placeHall` sorted the Rows by position and put the first ceil(n / 2) Rows in the near column and the rest in the far column, each Row facing by the parity of its index in its column, and set the cross aisle after the longest Row of the near column (`nearColumnEnd`). Requirement 11 replaces that arrangement: the Rows stand in blocks along the hall, one Zone_Block per Availability_Zone and the Regional_Block for the Rows that hold no Availability_Zone, with a Block_Aisle between each two neighbouring blocks, and each Row takes its side of the cross aisle and its facing from its order within its block (design choices 29 and 30). Racks stand side by side along a Row in `position` order (`Row.racks`), so a Row of up to `Racks_Per_Row` Racks is up to `Racks_Per_Row * 0.6` m long (12 m at the default of 20), and each side of the cross aisle is as wide as the longest Row that Racks_Per_Row allows, whatever Rows the Data_Hall holds (design choice 30). Within a block, neighbouring Rows on one side alternate their facing and share a front-to-front aisle or a back-to-back aisle: a shared aisle is 3.0 m wide, and the outer aisles at the wall behind the Hall_Entrance and at the far wall and the end aisles between a Row's outer end and the side wall are at least 3.0 m, all set by the one default aisle width `DEFAULT_AISLE_WIDTH` of `placeHall` (user decision, bugfix `low-equipment-not-visible`; this replaces the 1.2 m of decisions item 11). A Block_Aisle is 1.5 times the aisle width, 4.5 m by default (decisions item 46). The reason is the camera: with an eye height of 1.6 m and a 60° vertical field of view, a level camera sees a Rack face from a distance d only down to 1.6 − d × tan 30°, so 1.2 m aisles left every Rack_Slot below about 0.91 m out of view from every walkable point while the camera had no pitch. From 1.6 / tan 30° ≈ 2.77 m the level view reaches the floor at the Rack face, and a 3.0 m aisle lets the camera stand that far back while staying within the 3 m Interaction_Distance, so a User sees a whole Rack face at once. The same bugfix gives the camera a pitch (design choice 12), with which the lower Rack_Slots are also in view from nearer the face. The 3.0 m width satisfies the 1.2 m minimum of Requirement 1, criterion 9, which `placeHall` keeps as the lower limit of an explicit aisle width. With a Row pitch of about 4.2 m (1.2 m depth plus 3.0 m aisle), 33 Rows in two columns (17 in the larger column) needed a floor of about 32.4 by 74.4 m, against about 28.8 by 42.0 m with 1.2 m aisles: about 1.77 times deeper and about twice the area. The rendering spike measured a floor of 30.4 by 53.2 m, so the frame-rate target of Requirement 8 is to be measured again on the larger floor with the existing bench. The zone blocks make the floor deeper again and fix its width; design choice 30 gives the size at the scale target. A Rack_Beacon is a mast of radius 0.075 m standing on the centre of each Rack top from 2.0 m to 2.6 m, with its light band and its Health_State icon from 2.45 m to 2.6 m. The Cable_Trays have their bottom at 2.8 m, above every beacon, and run along each Row and along the cross aisle through every block and every Block_Aisle (Requirement 10, criterion 11; Requirement 11, criterion 11; decisions items 22 and 49). Requirement 3, criterion 3 is checked from four viewpoints per Row: the centre of the front aisle and the centre of the rear aisle, each 0.5 m beyond either end Rack, at the eye height of 1.6 m. A viewpoint lies 2.1 m to the side of the Row's centre line (half the 1.2 m Rack depth plus half the 3.0 m aisle), so the sight line to a beacon on that centre line enters the Rack footprint, 0.6 m from the centre line, 1.5 / 2.1 ≈ 0.71 of the way along its length, at a height of 1.6 + 0.71 × (h − 1.6) for a beacon point at height h. For the bottom of the light band at 2.45 m that is about 2.21 m, which clears the 2.0 m Rack tops, and since every sight line rises from 1.6 m to at most 2.6 m, none reaches the trays at 2.8 m. A face that looks onto a Block_Aisle has its viewpoints on the Block_Aisle's centre line, 0.6 + 0.75 × a from the Row's centre line (2.85 m by default), so its sight lines enter the footprint at (2.85 − 0.6) / 2.85 ≈ 0.79 of their length, at about 2.27 m for the band bottom, higher than from a shared aisle; at the 1.2 m minimum aisle width the Block_Aisle is 1.8 m, the viewpoint 1.5 m from the centre line, and the band bottom is crossed at about 2.11 m, still above the 2.0 m Rack tops. The blocks change no Row's length, height, or Racks, and the viewpoints move with their Row (decisions item 49). Nearer beacons hide a farther one only in part: seen from the aisle, each farther beacon sits at a smaller side angle, so the edge of its light band on the side away from the viewer stays uncovered. Property 2 checks this with ray tests from those viewpoints against the Rack boxes, the other beacons, and the trays. Row signs stand at both ends of each Row at eye height (Requirement 1, criterion 3).

12. **Hall_Entrance and Pointer_Look_Mode.** The Hall_Entrance is on the cross aisle at the near end of the Data_Hall, half an aisle width from the wall behind it, at camera height 1.6 m, facing along the cross aisle toward the far wall, so the first view looks down the cross aisle between the near side and the far side of every block and every aisle is reachable by walking from it (Requirement 1, criteria 8, 9). It stands before the first block, with the door behind it in that wall (decisions item 49). Because the cross aisle stands at a position across the hall that only Racks_Per_Row and the widths fix (design choice 30), the Hall_Entrance and the door keep their place across the hall when Rows are added. Pointer_Look_Mode is a hold-to-look mode: while the User holds the right pointer button the pointer movement rotates the camera, and releasing it leaves the mode. It does not use the browser Pointer Lock API, so Escape stays free for leaving Interactive_Mode and clearing the selection (Requirement 4, criterion 7; Requirement 5, criterion 13), which Pointer Lock would otherwise consume. **Pitch** (user decision, bugfix `low-equipment-not-visible`): the camera pose has a pitch as well as a heading, in radians, 0 level and positive up, clamped to ±60° (`PITCH_LIMIT`). In Pointer_Look_Mode horizontal pointer movement turns the heading and vertical movement tilts the pitch, both at 0.003 rad per pixel, moving the pointer up looking up (Requirement 2, criterion 2). The look keys of design choice 13 tilt it from the keyboard. At −60° the lower edge of the view is straight down, so a steeper pitch would show nothing more, and the forward direction keeps a horizontal part of at least 0.5, so the heading stays defined. Walking moves along the floor by the heading only, and the Overview_Map marker shows the heading only (Requirement 2, criteria 1 and 4). The Hall_Entrance and the Benchmark_Walk are level. Every move that faces a panel (`facePanel`: the Go_To_Control, search results, the Next_Issue_Control, the Rear_Panel control of the details, Tab, and the face-the-other-panel key) aims the camera at the centre of that panel, so the panel is in view in any Rack_Slot; with 3.0 m aisles the pose stands 1.5 m from the face, and the pitch runs from about −46.5° for Rack_Slot 1 of 48 to about +14° for Rack_Slot 48. The clamp after a Layout change, walking, and the Overview_Map click keep the pitch (Requirement 6, criterion 9). Animated camera moves interpolate the pitch with the position and, under reduced motion, place it at once, as for the heading (Requirement 9, criterion 5). No hall-view criterion fixes a level camera, so the pitch needs no change to `requirements.md`. **Sideways_Scroll** (user decision, 2026-11-30, decisions item 41): a sideways scroll over the canvas, such as a two-finger sideways swipe on a touchpad or a tilt of the mouse wheel, turns the camera without Pointer_Look_Mode (Requirement 2, criterion 14). The `wheel` handler reads `deltaX` only: a positive `deltaX` turns right and a negative one turns left. It converts `deltaX` by its `deltaMode` to Scroll_Pixels (pixels as given, lines × 16, pages × the canvas width) and turns the heading by `LOOK_RADIANS_PER_PIXEL` (0.003 rad) per Scroll_Pixel, the same angle per pixel as Pointer_Look_Mode. It calls `preventDefault` only on a wheel event that turns the camera, so a wheel event with a `deltaX` of 0 keeps its default. A wheel event with `ctrlKey` set, which is how browsers report a pinch or Ctrl+wheel zoom, is left to the browser and does not turn. `deltaY` is unused. The canvas registers its `wheel` listener with `{ passive: false }`, since a passive listener cannot call `preventDefault`, and the canvas and the page root carry `overscroll-behavior: none`, so a sideways swipe does not navigate the browser back or forward. The turn goes through the Navigation_Controller's `turnBy(radians)` entry point, which turns the heading at once outside Pointer_Look_Mode and is separate from `look(dx, dy)`, which still does nothing outside Pointer_Look_Mode.

13. **The keyboard map.** Movement_Keys: W or the Up arrow forward, A step left, S or the Down arrow backward, and D step right (Requirement 2, criterion 1). Turn_Keys (user decision, 2026-11-30, decisions item 41): Q or the Left arrow turns left and E or the Right arrow turns right, each held to turn the heading at 90° per second (`TURN_KEY_RADIANS_PER_SECOND`), combined with walking and tilting (Requirement 2, criterion 13). The Left and Right arrows turned from stepping to turning with that decision. Enter selects the focused Equipment, Component, or Link; Space enters Interactive_Mode on the focused panel and, pressed again, leaves it; Escape leaves Interactive_Mode, or clears the selection when no panel is interactive (Requirement 4, criterion 7; Requirement 5, criterion 13). Tab walks Equipment by Row, Rack, and Rack_Slot keeping the face (Requirement 9, criterion 2); on a panel in Interactive_Mode Tab walks its Components, Links, and controls (Requirement 9, criterion 14); at the last Equipment item Tab leaves the canvas to the next page element, which keeps WCAG 2.1.2 simple (Requirement 9, criterion 10). The face-the-other-panel key (Requirement 9, criteria 12, 13) is the comma key; the look keys (user decision, bugfix `low-equipment-not-visible`) are Page Up to look up and Page Down to look down, each held to tilt the pitch at 45° per second within the range of design choice 12, and End to level the view, which is a camera move and so is instant under reduced motion; the Next_Issue_Control is N; the Clear_Selection_Control is Escape or C; the Overview_Map opens with M and takes click-to-go within it. The Focus_Switch_Key (F6, configurable) is design choice 10. Every key is listed in the Keyboard_Help (Requirement 9, criterion 9). Movement keys are matched by physical key through `KeyboardEvent.code` (`KeyW`, `KeyA`, `KeyS`, `KeyD`, and the arrow codes), so the keys in the W, A, S, and D positions move the camera on non-QWERTY layouts too. The Turn_Keys are matched by `KeyboardEvent.code` as well (`KeyQ`, `ArrowLeft`, `KeyE`, `ArrowRight`): Q and E sit beside W in the left-hand key cluster, so the hand that walks also turns, and matching by `code` keeps them there on every layout, as for W, A, S, and D. On AZERTY, for example, the character "q" is printed on the physical A key, which steps left, and the physical Q key, which turns left, prints "a". Like every command, the Turn_Keys do nothing while Ctrl, Alt, or Meta is held. They are held keys like the movement keys, so their release is matched by `code` whatever the modifiers, and a turn stops when its key is released. Every other command key is matched by the character it produces, through `KeyboardEvent.key`, with letters compared case-insensitively, so N, C, M, Enter, Space, Escape, Tab, and the Focus_Switch_Key follow the layout's labels. The face-the-other-panel key is one of these command keys and is matched by `KeyboardEvent.key` equal to `,`, wherever the layout puts the comma. The look keys are command keys too, matched by `KeyboardEvent.key` equal to `PageUp`, `PageDown`, and `End`; these named keys give the same value on every layout, Mac laptops produce them with Fn+Up, Fn+Down, and Fn+Right, and no other command uses them. Page Up and Page Down are held keys like the movement keys, so their release is matched by `key` whatever the modifiers, their key repeats are let through, and their default page scrolling is prevented. Like every command, they do nothing while Ctrl, Alt, or Meta is held, so Ctrl+Page Up and Ctrl+Page Down keep switching browser tabs. The look keys are the named keys Page Up, Page Down, and End because those keys give the same `key` on every layout and carry no other command. A letter beside W, A, S, and D would stay there on every layout only if it were matched by `code`, as the Movement_Keys and the Turn_Keys are, and every other command letter is matched by `key` so that it follows the printed label.

14. **The VM_Marker and the Compute appearances.** The VM_Marker is a bold diagonal hatch band across the server's front and rear faces plus the letters "VM", a shape-and-text cue readable without colour (Requirement 1, criterion 5). The Compute appearances are: `compute-host-server` a plain 1-slot server face with a Status_LED, `compute-vm-server` the same face with the VM_Marker, `compute-host-rack` and `compute-vm-rack` Overview_Map cells that differ in outline (solid for Host_Rack, double for VM_Rack) so Rack_Kinds are distinct without colour (Requirement 3, criterion 10). (bugfix `component-labels-and-marker-overlap`) The VM_Marker and the other face furniture are reserved from the Component area (design choice 4), so no Component marker or label covers them: the Status_LED, its Health_State icon, the hatch band, the "VM" text, the Power_Indicator with its Unknown "?" text, and each face label of a plain unit or an appearance (a field label at the width of 16 code points). On a VM_Server face of a 40-slot VM_Rack (0.6 m by 0.05 m, face coordinates from the centre), the Component area runs from u = −0.081 m to 0.288 m on the rear and from −0.081 m to 0.2576 m on the front, where the Power_Indicator (0.268 to 0.288 m) and the bound extent of its "?" text at a 24 mm em (±0.0144 m about 0.278 m) are reserved with the 6 mm clearance. On a Host_Server face it runs from −0.236 m to 0.288 m. When a face has no free interval, the face label is ignored for the area.

15. **Component labels.** Each drawn Component carries a label of its display fields (Requirement 10, criterion 4), rendered from the glyph atlas at a fixed world height of 9 mm, which the spike measured as about 8 px at 1 m and under 1 px at 10 m (spike finding 8). The label is drawn at full size but is legible only when the camera is near; readability at a distance comes from the tooltip on point or focus (Requirement 3, criterion 20) and from the Interactive_Mode panel, which lists every Component and its fields at any distance (Requirement 4, criterion 20). The label therefore satisfies the criterion without the renderer scaling text to stay legible, which would crowd the view at the scale target. (bugfix `component-labels-and-marker-overlap`) The label is drawn 4 mm in front of the face (`LABEL_FACE_OFFSET = 0.004`), in front of the plate, the indicators, and the face text (`PLATE_OFFSET < INDICATOR_OFFSET < TEXT_OFFSET < LABEL_FACE_OFFSET ≤ COMPONENT_FACE_OFFSET`), and its text uses polygon offset 3 (`COMPONENT_LABEL_POLYGON_OFFSET`), so the plate never hides it. Each label lies inside its label box: from the bottom edge of the Component's marker to the bottom of its grid cell, inset 1 mm on each side (`LABEL_SIDE_GAP`). The anchor sits below the marker as before (13.5 mm below the cell centre on a 1U face, box −8 to −20 mm) and moves to the box's vertical centre when the box is shorter. A label that fits its box is drawn at the 9 mm em; one that does not is shrunk uniformly about its origin until it fits, and never cut (`layoutText` with `bounds`). The label text and colour are unchanged.

16. **Reduced_Detail_Mode reductions.** While active: the effective Component_Draw_Distance is the smaller of the stored value and 4 m; Links draw as single-pixel lines along their route rather than ribbons in their Link_Kind appearance; and multisample anti-aliasing is dropped by rendering to a non-multisampled target. The WebGL context's own `antialias` is fixed at context creation and is not changed; the mode toggles an MSAA render target instead. The stored Rackwalk_Settings are unchanged (decisions item 23).

17. **The low-frame-rate detector and the Session.** `fpsTrigger(frameTimestamps)` is pure. It groups frame timestamps into consecutive 1-second windows, computes the frames per second of each, and reports a trigger when ten consecutive windows are each under 20 frames per second (Requirement 8, criterion 4). Timestamps while the tab is hidden are excluded, as the spike's run 2 showed a hidden tab must not count. The offer is made at most once per Session (Requirement 8, criterion 8); before access-and-audit a Session is one browser tab lifetime, marked by a flag in `sessionStorage`, so a reload within the tab does not re-offer and a new tab does. access-and-audit replaces this with the real Session.

18. **The removed-Data_Hall message.** When the current Data_Hall leaves the Data_Hall list, the client closes it, clears the selection, opens the Hall_Selector, and shows a dismissible message "The data hall {regionName} ({connectionName}) is no longer available." naming the removed Data_Hall from its last known summary (Requirement 6, criterion 11; decisions item 8).

19. **The Stale_Indicator and server time.** `CloudConnectionStatus` gives `lastSuccessfulRefresh` in server epoch milliseconds (null before the first refresh) and `refreshInterval`, not a stale flag (`connection.ts`), so staleness changes with the passage of time. `isStale(status, serverNow)` is pure: it returns false when `lastSuccessfulRefresh` is null (no refresh yet, shown as "awaiting first refresh" rather than stale), and otherwise true when `serverNow - lastSuccessfulRefresh` exceeds the Staleness_Threshold of three Refresh_Intervals (Requirement 6, criteria 4, 8). The client estimates server time with a clock offset. The wire carries no server send time: `StateSyncUpdate` and `CloudConnectionStatus` hold no timestamp other than `lastSuccessfulRefresh`. The client therefore reads the HTTP `Date` header, which Node's HTTP server sets on every response, of each Data_Hall list and Layout-and-state response, computes `offset = Date header - client receive time`, and keeps the most recent offset, so `serverNow = Date.now() + offset`. The header's 1-second resolution is small against the smallest Staleness_Threshold of 15 seconds (three times the minimum Refresh_Interval of 5 seconds). This needs no contract change. A one-second timer re-evaluates `isStale` for every Cloud_Connection, so the indicator appears and clears with time even when no update arrives.

20. **Next_Issue cursor and wrap.** `nextIssue(state, geometry, cursor)` is pure. The cursor is the key of the last Next_Issue target, or the focused Equipment item, or none. The order is Severity_Order then Row, Rack, Rack_Slot over the Critical and Degraded Equipment of the current Data_Hall, each once; `nextIssue` returns the first item after the cursor in that order, wrapping to the first item after the last, and the first item when the cursor is none. The cursor records its item's Row, Rack, and Rack_Slot position and the Health_State the item had when it became the cursor, with an item that was then neither Critical nor Degraded counted as Critical. When the cursor item is no longer Critical or Degraded, or has left the Data_Hall, `nextIssue` continues from the cursor's recorded position: it places that position in the order by the recorded Health_State and returns the first Critical or Degraded item that the order places after that position, wrapping to the first item when none follows, instead of jumping back to the first item. It is independent of which View_Layers are on (Requirement 4, criterion 22).

21. **Picking.** Pointer and keyboard picking are CPU ray tests against the pure geometry, not GPU colour picking, so they are testable and need no extra render pass. A pointer pick casts a ray from the camera through the pointer and tests Rack boxes first; within the nearest Rack it tests the slot rectangles on the facing face for Equipment, then the Component rectangles on that face; Links are picked by screen-space distance from the ray to each drawn Link's projected polyline. The Interaction_Distance check (Requirement 4, criterion 1) is applied to the hit: a Front_Panel or Rear_Panel enters Interactive_Mode only when the camera is within Interaction_Distance of that face. Keyboard picking uses the focused item directly.

22. **Interactive_Mode panel placement.** The Front_Panel or Rear_Panel content in Interactive_Mode is a Preact panel docked to the side of the viewport, anchored by a leader line to the projected position of the Equipment face, rather than drawn in 3D on the face. This keeps panel text on an opaque background for contrast (Requirement 9, criterion 6) and keyboard-reachable, and avoids rendering legible DOM onto a GPU surface.

23. **Search result routing by category.** On selecting a search result the client routes by the record (`SearchRecord` in `wire.ts`): an entity record that carries a Row and Rack, or a Component record, navigates to the Equipment or the Rear_Panel (Requirement 2, criterion 7); a record whose `kind` is the `membershipGroupEntityKind` of some membership Association_Kind in the public declarations is a Group_Entity and becomes the Selected_Group_Entity (Requirement 5, criteria 25, 29; Dependencies item 11); any other entity without a Row and Rack shows its details in an Overlay_Panel without moving the camera (Requirement 2, criterion 9; decisions item 30).

24. **Search ordering and paging are server-side, with a keyset cursor.** The backend orders and pages the search, because at the scale target a short term matches most of the 150,000-plus records and no response of that size can be returned and shown within one second (decisions item 31; `search-service.ts` header). The client sends the term, the current Data_Hall (for the order of Requirement 2, criterion 10), and, for more results, a continuation cursor, and shows the returned page and total. The cursor is a keyset cursor: it carries the full sort key of the last result on the page (the equals-the-term flag, the in-current-Data_Hall flag, the folded name, the folded `providerId`, and the record key), and the next page returns the matches whose sort key is strictly greater. A keyset cursor, unlike an offset, neither repeats nor skips a record that is present and unchanged in both the page before and the page after an index change between requests. The contract and backend changes this needs are listed below.

25. **Incremental indices and the reducer change set.** The `DisplayedState` indices (Components by entity, Links by Component, pair relationships by item, group entity to members, member to group entities) are maintained incrementally by the reducer, never rebuilt from scratch, because the one-off measurement in this design put a full rebuild at 0.6 to 0.9 s, past the one-second bound of Requirement 8, criterion 3. `applyHallPart(state, part)` mutates the `DisplayedState` it is given, applying the `hall` part to the keyed maps and the indices, and returns a `HallChangeSet` naming the touched Racks, Equipment, Components, Links, relationships, and memberships. It is deterministic and does no I/O, but it is not pure. Mutating in place means no 130,000-entry map is copied per update. The caller owns the state, and the property tests clone the state before applying a part when they need the state from before.

26. **Benchmark harness, the Benchmark_Walk path, and owed measurements.** The Network_Extension and the Generic_Extension are specs 7 and 8 and are not built when hall-view is, so the client benchmark runs against a backend started in-process from a backend bench entry with the Compute_Extension and the fixture Extension (`packages/backend/test/support/fixture-extension.ts`) at `FIXTURE_SCALE_COUNTS`, which builds one Data_Hall at the full scale target (as `packages/backend/bench/hall-data.perf.ts` already does), serving the built client. The fixture kinds have no client appearances, so they draw in the plain fallback appearances, which is the heaviest text case. network-topology and generic-resources re-run the benchmark with their real appearances. The Benchmark_Walk path is fixed here over the geometry of design choices 11, 29, and 30: start at the Hall_Entrance; walk the front aisle of a Row full length; cross to the rear aisle of that Row and walk it at 0.6 m from the rear faces (within Interaction_Distance of the Rear_Panels); walk the cross aisle under the cross Cable_Tray through every block and every Block_Aisle to the far end; stop in front of the Rack whose Equipment holds the most Components, on the face that holds them, for two seconds; return along the far outer aisle, the end aisle at the near side's wall, and the near outer aisle to the start. The Row end that the walk rounds is the Row's outer end, which `benchmarkWalk` takes from the Row's `side` (the smaller x on the near side, the larger x on the far side) in place of the former `column`. The return along the near side's end aisle passes every Block_Aisle where it meets the side wall. Every leg stays in the Walkable_Area at every aisle width: the end aisle at x = a / 2 lies between the wall and the Cooling_Units, whose end aisles are at least a wide (Requirement 11, criterion 21). Speed is 1.5 m/s, the camera faces along the path, the loop is at least 60 s, the first 30 frames are a warm-up and excluded, and the clock pauses while the tab is hidden. The harness reports the average of each 60-consecutive-second window and the slowest window (Requirement 8, criterion 1). Beyond the owed spike items that decisions items 36 and 37 already name (the Reference_Hardware walk, the walk with the generic or fixture Racks, a 1,000-change update during the walk, and Edge, Firefox, Safari), the plan adds the two remaining "Not Yet Measured" items of `rendering-spike.md`: a run with Links drawn as simple lines and anti-aliasing dropped (to measure what the Reduced_Detail_Mode gains and to test spike finding 5 about Link cost) and a run without culling (to measure what the view cull gains).

27. **Rackwalk_Settings ranges.** The Component_Draw_Distance ranges from 2 to 40 m (default 10, the default of the glossary). The 2 m minimum keeps the Components of the Rack in front of the camera drawn while the User stands at a panel within the 3 m Interaction_Distance. The 40 m maximum is a little longer than the longest Row aisle, which runs from a side wall to the cross aisle and is 33.6 m long at the largest Racks_Per_Row of 50 (design choice 30); a longer distance would draw Components too far away to read (spike finding 8 puts a 9 mm label under 1 pixel at 10 m) and would add GPU work. Requirement 8, criterion 1 is measured at the default of 10 m, and a User who sets a longer distance and gets a low frame rate is offered the Reduced_Detail_Mode (decisions item 27). The walking speed ranges from 0.5 to 5 m/s (default 1.5, Requirement 2, criterion 1); the Focus_Switch_Key and the reduced-motion and Reduced_Detail_Mode flags have no range. A View_Layer absent from `viewLayersOn` starts on.

28. **View_Layer state keyed by Extension name; Extensions without a View_Layer.** `viewLayersOn` is keyed by the Extension name (`ExtensionDeclarationPublic.name`), which is stable, not by the View_Layer display name, which is not. `viewLayer` is optional in the public declaration, and the Compute_Extension and the Generic_Extension declare none (`extension.ts`; decisions items 37, 64). The kinds of an Extension without a View_Layer are always shown and never filtered by a View_Layer, so the Hosting_Association highlight (Requirement 5, criteria 2, 3) and the Compute Equipment are unaffected by any View_Layer toggle. The View_Layer_Control lists only Extensions that declare a View_Layer (Requirement 10, criterion 12).

29. **Block assignment is a pure function of the Rows** (Requirement 11, criteria 1 and 3 to 5; decisions items 43 to 45). `assignBlocks(rows)` in `geometry/blocks.ts` returns the blocks of a Data_Hall in their order along the hall, from the wall behind the Hall_Entrance:
    1. Sort the Rows by `position`, then by identifier in code-unit order (`byPositionThenId`, the order `placeHall` already uses).
    2. Walk the sorted Rows. A Row whose `availabilityZone` is a string joins the Zone_Block of that zone, created at its first Row; a Row whose `availabilityZone` is null joins the Regional_Block. Zones compare as exact strings, as the Layout_Mapper names them. Because the walk is in position order, the Zone_Blocks come out in the order of the lowest position among their Rows, and the Rows of each block in position order.
    3. With k Zone_Blocks, insert the Regional_Block, where the Data_Hall has a Row without an Availability_Zone, at index ceil(k / 2) of the Zone_Block list. With k = 0 it is the only block; with k = 1 it stands after the one Zone_Block; with k = 2 it stands between them; with k = 3 after the second (decisions item 45).
    
    A block's identifier is `zone:` followed by the zone name, or `regional`, as a branded `BlockId`, so a zone named `regional` cannot clash with the Regional_Block. `assignBlocks` reads only `id`, `position`, and `availabilityZone` of each Row and never changes the Layout, so every Row keeps its identifier and position, every Rack its Row and position, and every Equipment item its Rack_Slots (criterion 1; decisions item 43). The orders of the Next_Issue_Control (design choice 20) and of Tab (design choice 13) keep following the Row positions of the Layout, not the blocks (decisions item 44).

30. **Placement within the blocks, and side widths fixed by Racks_Per_Row** (Requirement 11, criteria 2 and 6 to 11, 20, and 21; decisions items 46, 47, 49, and 53). `placeHall` places the blocks of `assignBlocks` with the following quantities, all in metres: a the aisle width (`options.aisleWidth`, at least 1.2), c the cross aisle width (`options.crossAisleWidth`, at least 1.2), D = `RACK_DEPTH` = 1.2, w = `RACK_WIDTH` = 0.6, u = `COOLING_UNIT_LENGTH` = 0.6, g = 1.5 a the Block_Aisle width (`BLOCK_AISLE_FACTOR` = 1.5), and R the effective Racks_Per_Row, which is the larger of `options.racksPerRow` and the Rack count of the longest Row (design choice 31).

    **Across the hall (x).** Each side of the cross aisle is S = a + u + R w wide: 15.6 m at the defaults (a = 3.0, R = 20), 33.6 m at R = 50 (criterion 20). The near side runs from x = 0 to S, the cross aisle from S to S + c, and the far side from S + c to 2 S + c, the far wall; the spine, the centre line of the cross aisle, is at x_s = S + c / 2. A Row of r Racks has its inner end at the cross aisle (criterion 21): on the near side its footprint runs from S − r w to S and its Cooling_Unit from S − r w − u to S − r w; on the far side its footprint runs from S + c to S + c + r w and its Cooling_Unit from there to S + c + r w + u. The end aisle between the Cooling_Unit and the side wall is S − r w − u = a + (R − r) w wide, at least a, and wider for a Row of fewer than R Racks. A Row without Racks has a zero-length footprint at the cross aisle, no Cooling_Unit, and no obstacle, as before. None of these positions depends on another Row, so the cross aisle and the side walls stand where R, a, and c put them (criterion 22). The Rows of both sides, the aisles along them, and the Block_Aisles run from the side wall to the cross aisle, which joins them all.

    **Along the hall (z).** Let the blocks be numbered b = 0 to B − 1 in hall order, and let block b hold m_b Rows. Its near side holds n_b = ceil(m_b / 2) Rows and its far side f_b = floor(m_b / 2). Its Rows take a span of L_b = n_b D + (n_b − 1) a along the hall. The blocks start at z_0 = a, after the outer aisle at the wall behind the Hall_Entrance, and z_(b+1) = z_b + L_b + g, so a Block_Aisle of width g lies between the spans of each two neighbouring blocks. The far wall stands at Z = z_(B−1) + L_(B−1) + a, after the outer aisle of the last block; a Data_Hall without Rows has Z = a. In closed form, Z = (Σ n_b)(D + a) + a + 0.5 a (B − 1) for B ≥ 1, which is item 46's growth over the former Z = ceil(n / 2)(D + a) + a: half an aisle width per Block_Aisle and one Row band of D + a for each two blocks that hold an odd number of Rows.

    **Rows within a block.** Row i of block b, counting from 0 in position order, stands on the near side when i is even and on the far side when i is odd (criterion 6), with index j = floor(i / 2) on its side. Its footprint runs along the hall from z_b + j (D + a) to that plus D. It faces −z, toward the wall behind the Hall_Entrance, when j is even and +z when j is odd (criterion 7), so Rows j and j + 1 on one side of one block share a back-to-back aisle when j is even and a front-to-front aisle when j is odd. A Row's side and facing therefore depend only on i, its order within its block.

    **The aisle of each face.** The face of a Row that looks toward the smaller z has as its aisle: for j = 0 in block 0, the outer aisle from z = 0 to z_0, of width a; for j = 0 in a later block, the part on the Row's side of the Block_Aisle before the block, of width g (criterion 9); for j > 0, the shared aisle of width a toward Row j − 1. The face that looks toward the larger z has as its aisle: for a Row that is not the last on its side, the shared aisle of width a toward Row j + 1; for the last Row on a side that holds n_b Rows, the part on its side of the Block_Aisle after the block (width g), or in the last block the outer aisle of width a to the far wall; and for the last Row on a far side that holds one Row fewer (m_b odd), an outer aisle of width a, beyond which one Row band of D lies open before the Block_Aisle or the far wall. Every aisle is at least a ≥ 1.2 m wide (Requirement 1, criterion 9).

    **Block_Aisles, bands, and outlines.** The Block_Aisle after block b runs across the whole hall, from x = 0 to 2 S + c, and from z_b + L_b to z_(b+1) (criterion 8); its parts on the two sides and its crossing of the cross aisle are named apart. The floor band of block b (criterion 2) runs across the whole hall and along it from the centre line of the Block_Aisle before the block (z = 0 for block 0) to the centre line of the Block_Aisle after it (z = Z for the last block), so each two bands meet only on a centre line. The outline of block b, which hall-polish draws on the floor (hall-polish Requirement 28, criterion 2) and this spec draws on the Overview_Map (criterion 12), runs from x = a / 2 to 2 S + c − a / 2 and from z_b − a / 2 to z_b + L_b + a / 2, so the outlines of two neighbouring blocks lie g − a = a / 2 apart in the Block_Aisle between them. The cross aisle enters each block where the spine crosses the outline's two edges across the hall.

    **Cable_Trays and the Hall_Entrance.** Each Row's tray runs over its centre line from its outer end to the spine, as before. The cross tray runs along the spine from the centre line of the first Row band of block 0, z_0 + D / 2, to that of the last Row band of block B − 1, z_(B−1) + L_(B−1) − D / 2, through every block and every Block_Aisle between, and every Row tray meets it at the spine (criterion 11), so `routeLink` needs no change for a Link between two blocks. The Hall_Entrance is at (x_s, 1.6, a / 2) with heading 0 (design choice 12), and the door is in the wall behind it on the spine.

    **Example.** A Data_Hall with Rows at positions 1, 3, and 4 in zone-a, 2 and 5 in zone-b, and 6 without an Availability_Zone has the blocks zone-a (Rows 1, 3, 4), the Regional_Block (Row 6), and zone-b (Rows 2, 5), because k = 2 puts the Regional_Block after ceil(2 / 2) = 1 Zone_Block. In zone-a, Row 1 is near j = 0 facing −z, Row 3 is far j = 0 facing −z, and Row 4 is near j = 1 facing +z; L = 2 × 1.2 + 3.0 = 5.4 m, and the far side's Row 3 has an outer aisle with one open Row band behind it. The plan, as the Overview_Map shows it with the wall behind the Hall_Entrance at the top and the near side on the left (the right of a User who stands at the Hall_Entrance facing the far wall):

    ```
                        wall behind the Hall_Entrance (z = 0), door on the spine
      x = 0 +---------------------------+-------+---------------------------+ x = 2S + c
            |  outer aisle (a)          |   E   |  outer aisle (a)          |
            |      CU[ Row 1 ▒▒▒▒▒▒▒▒ ] |       | [ Row 3 ▒▒▒▒▒▒ ]CU        |  zone-a
            |  shared aisle (a)         |       |  outer aisle (a)          |
            |  CU[ Row 4 ▒▒▒▒▒▒▒▒▒▒▒▒ ] | cross |  (open Row band)          |
            |===== Block_Aisle (1.5a) ==| aisle |===========================|
            |          CU[ Row 6 ▒▒▒▒ ] |  (c)  |                           |  Regional_Block
            |===== Block_Aisle (1.5a) ==|       |===========================|
            |        CU[ Row 2 ▒▒▒▒▒▒ ] |       | [ Row 5 ▒▒▒▒▒▒▒▒ ]CU      |  zone-b
            |  outer aisle (a)          |       |  outer aisle (a)          |
            +---------------------------+-------+---------------------------+
                                     far wall (z = Z)
              near side, width S                   far side, width S
    ```

    **Size at the scale target.** Across the hall the floor is 2 S + c = 33.6 m at the defaults, the same as `placeHall` gave a Data_Hall whose Rows hold 20 Racks, and 69.6 m at R = 50. A Data_Hall whose Rows hold two Racks each is now also 33.6 m wide, where it was 12.0 m (decisions item 53, trade-off). Along the hall, 55 Rows in three Zone_Blocks and the Regional_Block take Σ n_b ≤ (55 + 3) / 2 = 29 Row bands, because 55 is odd and so at most three of the four blocks hold an odd count, so Z ≤ 29 × 4.2 + 3.0 + 4.5 = 129.3 m against 28 × 4.2 + 3.0 = 120.6 m before: at most 8.7 m deeper. Decisions item 51 estimates "up to about 13 meters", which by the rule of item 46 needs five blocks with an odd count; the bound of this formula is the one the Client_Benchmark checks (Requirement 8; hall-polish Requirement 27).

31. **Racks_Per_Row reaches `placeHall` as a geometry option** (Requirement 11, criteria 20 to 22; Dependencies, item 12; decisions item 53). `GeometryOptions` gains `racksPerRow: number`, the Racks_Per_Row in effect for the Data_Hall. `resolveOptions` keeps a whole number from 1 to 50 (`CORE_SETTING_RANGES.racksPerRow` of `@rackwalk/contract`) and puts the default of 20 in place of an absent, fractional, or out-of-range value. The value comes from the hall data: hall-model design choice 18 adds `LayoutAndState.racksPerRow` and the `{ change: "racks-per-row" }` HallChange, and hall-model task 20.2 stores it as `DisplayedState.racksPerRow` and sets the change set's `hall` flag when it changes. The Hall_Renderer, the only production caller of `placeHall` and `planHallChange`, builds its options from the state on each call (`#geometryOptions(state)` adds `racksPerRow: state.racksPerRow`), and on each change set it compares `state.racksPerRow` with `geometry.options.racksPerRow` and re-places the geometry when they differ, as for a Layout change. The change set's `hall` flag, which task 20.2 sets for the change, also covers changes of the Data_Hall's Health_State, Cloud_Connection_Status, and Capability_Set, so the flag alone would re-place the hall far more often than needed. The resolved value lands in `geometry.options`, which `rePlaceHall` already compares (`reuseOptions`), so a change of Racks_Per_Row counts as a moved frame and the second pass of `rePlaceHall` places every Row again.
    - **Defensive widening.** `placeHall` takes R as the larger of `options.racksPerRow` and the longest Row's Rack count, so a Row longer than Racks_Per_Row, which hall-model Requirement 3, criterion 8 and administration Requirement 3, criterion 8 never send, widens both sides instead of crossing the cross aisle. Criterion 22 then holds for every Layout that keeps every Row within Racks_Per_Row, which every Layout of hall-model does.
    - **Why an option and not a new parameter.** The value is data of the Data_Hall, not a setting of the renderer, so a separate hall input would describe it better. An option keeps the existing `placeHall(dataHall, options)` and `rePlaceHall(previous, dataHall, changed, options)` signatures, which 59 client source and test files call (83 with `rePlaceHall` and the `fixedHall` fixture), and reuses the option comparison that already turns a changed option into a moved frame. A field of the contract's `DataHall` was ruled out by hall-model design choice 18, which keeps the stored Layout's shape. Using the largest Racks_Per_Row of 50 for every Data_Hall would need no value at all but would make every Data_Hall 69.6 m wide (decisions item 53).

### Backend and contract changes this spec requires

These are additive and listed here in one place.

- **Contract (`packages/contract/src/wire.ts`).** Add to the search route the query parameters for the current Data_Hall and the continuation cursor, and give `SearchResponse` a `total` count and an optional next-cursor. Add a `SearchCursor` type (the sort key described in design choice 24) and the pure comparison and paging helpers if both sides need them; the ordering and paging run on the backend, so the helpers live in `@rackwalk/backend` unless the client later needs them, in which case they move to `@rackwalk/contract`. `foldForSearch` stays in the backend and is reused for the "equals the term" comparison.
- **Backend search (`packages/backend/src/search/search-service.ts`).** Add the ordering of Requirement 2, criterion 10 (equals-the-term first, then current Data_Hall, then folded name, folded `providerId`, then record key as the total-order tie-break) and keyset paging that returns the first or next 100 results and the total; update `search-service.test.ts` and `search-service.property.test.ts`.
- **Backend route (`packages/backend/src/server/hall-routes.ts`).** Parse the new query parameters and return `results` (at most 100), `total`, and the next cursor; update its tests.
- **Backend server (`packages/backend/src/server/create-server.ts`).** Serve the built client with `@fastify/static` from a directory named in the Backend_Configuration, so the backend does not depend on the client package. Add the directory to `serverConfigSchema` in `packages/contract/src/schemas/backend-config.ts` as an optional `clientAssetsDir`.
- **Backend bench entry.** A new `packages/backend/bench/` entry starts the backend in-process with the Compute and fixture Extensions at `FIXTURE_SCALE_COUNTS` and serves the built client for the client benchmark (design choice 26).
- **Racks_Per_Row in the hall data (owned by hall-model).** `LayoutAndState.racksPerRow`, the `racks-per-row` HallChange, and `DisplayedState.racksPerRow` come from hall-model design choice 18 and hall-model tasks 19 to 21, task 20.2 being the client part. Requirement 11 needs them before its geometry can fix the side widths (design choice 31); hall-view adds no other contract or backend change for the zone blocks.

The root `npm run build` is `tsc -b` (steering `rackwalk-tech.md`). `@rackwalk/client` joins the build as a composite project reference with `emitDeclarationOnly` for type-checking, and the Vite bundle is a separate step. Adding the Vite step to the root build changes a command the steering file fixes, so this design proposes it and marks it as needing a steering update that the user confirms; until then the client builds through its own `build` script. The Vite dev server proxies `/api` and the State_Sync WebSocket (`STATE_SYNC_PATH`) to the backend for development.

## Components and Interfaces

All types the client shares internally live in `@rackwalk/client`; the wire types come from `@rackwalk/contract`. Pure modules take and return plain data; impure modules (renderer, transport, DOM) wrap them.

### BackendClient (transport)

```ts
interface BackendClient {
  fetchDataHallList(): Promise<DataHallListResponse>;                        // Dependencies item 1; Req 1.7
  fetchLayoutAndState(id: DataHallId): Promise<LayoutAndState>;              // Dependencies item 2
  search(req: SearchRequest): Promise<SearchResponse>;                      // Dependencies item 5; Req 2.6, 2.11
  connect(handlers: SocketHandlers): SocketHandle;                          // STATE_SYNC_PATH
}
interface SearchRequest { term: string; currentDataHall?: DataHallId; cursor?: SearchCursor; }
interface SocketHandle { setOpenDataHalls(ids: DataHallId[]): void; close(): void; }
interface SocketHandlers {
  onAck(ack: OpenDataHallsAck): void;      // resolves the FIFO-matched pending open (design choice 7)
  onUpdate(update: StateSyncUpdate): void; // buffered until the gating ack
  onOpen(): void;                          // resets the backoff attempt counter
  onClose(): void;                         // drives the Disconnected_Banner and reconnection
}
```

`search` sends the term, the current Data_Hall, and an optional cursor and returns the page and total (design choice 24). Reconnection drives `nextBackoff` and the reload-before-remove-banner order described in the Architecture section.

### State_Sync client reducer (deterministic, mutating, with a change set)

```ts
function fromLayoutAndState(response: LayoutAndState): DisplayedState;              // pure: builds a new state
function applyHallPart(state: DisplayedState, part: HallPart): HallChangeSet;      // mutates state (design choice 25)
function applyDataHallListPart(list: DataHallListState, part: DataHallListPart): DataHallListState;

interface HallChangeSet {
  racks: Set<RackId>; equipment: Set<EntityKey>; components: Set<ComponentKey>;
  links: Set<LinkKey>; associations: boolean; memberships: Set<ItemKey>;
}
```

`applyHallPart` applies the `changes` to the given state in the contract's fixed order (additions and replacements of Rows, Racks, entities, placements, Components, Links; then removals in the reverse dependency order; then Health_States, status, and Capability_Set) and applies `associations.added` and `associations.removed` (`wire.ts`). Each change replaces a keyed record whole or removes it; a removal removes the named record and its Health_State only, and never anything implicitly, because the contract sends each removal as its own change. It maintains the indices incrementally and names every touched thing in the `HallChangeSet`. Pair relationships are stored in a set keyed by Association_Kind and both item keys, so applying the same part twice has no further effect. Group memberships are stored as two indices (group entity to member keys, member key to group entities) built from the `groupEntities` on each member record; the reducer never computes the full set of co-member pairs, which would be quadratic at the scale target's 500,000 memberships (review A4).

### Selection and associations (pure)

```ts
type Selection =
  | { kind: "none" }
  | { kind: "item"; key: ItemKey }            // Selected_Item (Req 5.1, 5.18, 5.19)
  | { kind: "group"; key: EntityKey };        // Selected_Group_Entity (Req 5.25)

interface AssociationResult {
  groups: { kind: KindName; category: "association" | "link"; members: ItemKey[] }[];
  highlighted: ReadonlySet<ItemKey>;
}
function resolveAssociations(
  state: DisplayedState, selection: Selection, layersOn: ReadonlySet<string>, decls: ExtensionDeclarationPublic[],
): AssociationResult;
```

`resolveAssociations` computes, from the Hosting_Associations, pair Association_Kind relationships, Links, and group-membership indices of the `DisplayedState`, the set that Requirement 5 criteria 2, 3, 20 to 23, 27, and 34 relate to the selection. A kind declared by an Extension that has a View_Layer is included only while that View_Layer is on; a kind of an Extension without a View_Layer (the Hosting_Association among them) is always included (design choice 28). Membership Associated_Items for a Selected_Item (Requirement 5, criterion 20) are the union over the item's group entities of each membership kind of the other members of those group entities, read from the index; a Selected_Group_Entity's members (Requirement 5, criteria 27, 34) are read from the same index. `membersOfGroupEntity` from the contract serves as the test oracle. This function is the model that Requirement 5 criteria 15, 16, 33, and 34 test against.

Correction (network-topology design choice 20, 2026-12-02): two membership Association_Kinds can share one group entity kind, as Network_Membership and Network_Representation share Network. The public declaration parts therefore carry `memberRecordKinds` for each membership Association_Kind: its listed Component_Kinds and Link_Kinds, and for each listed Equipment_Kind the entity kind that the Equipment_Kind represents. `addGroupMembers` relates a member under a membership Association_Kind only where that list holds the member's record kind, or where the list is absent. For a Selected_Item it also requires that the list holds the Selected_Item's own record kind, so a selected member relates only to the members of its own Association_Kind. The members of a Selected_Group_Entity are grouped the same way.

### Hall geometry (pure)

```ts
interface HallGeometry {
  bounds: Rect; entrance: Pose; aisles: AisleSegment[]; crossAisle: Rect;
  blocks: BlockPlacement[];                 // in hall order (Req 11.1 to 11.5; design choices 29, 30)
  blockAisles: BlockAisle[];                // between each two neighbouring blocks (Req 11.8)
  racks: Map<RackId, RackPlacement>; rows: Map<RowId, RowPlacement>; cableTrays: TraySegment[];
}
function assignBlocks(rows: readonly Row[]): BlockAssignment[];       // Req 11.1, 11.3 to 11.5 (design choice 29)
function placeHall(dataHall: DataHall, options: Partial<GeometryOptions>): HallGeometry;  // options.racksPerRow (design choice 31)
function clampToWalkable(geometry: HallGeometry, p: Vec2): Vec2;     // Req 2.3, 6.9 (nearest point)
function beaconSightLinesClear(geometry: HallGeometry): boolean;    // Req 3.3 (ray tests)
function blockOfRow(geometry: HallGeometry, row: RowId): BlockPlacement | undefined;
```

The dimensions and arrangement are design choices 11, 29, and 30. `beaconSightLinesClear` casts rays from the four viewpoints of each Row (the centre of the front aisle and of the rear aisle, 0.5 m beyond each end Rack, at 1.6 m) to points across the light band of each Rack_Beacon in that Row, tests them against every Rack box, every other beacon mast, and every Cable_Tray, and returns true when at least one ray to each beacon's light band is unblocked from every viewpoint. It is the basis of Property 2.

`rePlaceHall(previous, dataHall, changed, options)` (`geometry/re-place-hall.ts`) keeps its contract: the result equals `placeHall(dataHall, options)`, and only the Rows that a change names, or whose Row or Rack placement no longer equals the previous one, are placed again with their Equipment. The blocks change which Rows move. A Row added to block b, or a Row whose block changes, leaves the blocks before b in place when b keeps its index, moves every later block along the hall by one translation when L_b changes, and can move one Zone_Block from beyond the Regional_Block to before it when a new Zone_Block makes ceil(k / 2) grow (decisions item 45). The second pass already finds those Rows through `keepsEquipment` and places them again with their Equipment, so it needs no new case. What it no longer meets is a Row that widens its side, because no Row sets the width of a side any more (criteria 20 and 22). A change of `options.racksPerRow` moves the frame and every Row. The header comment of `re-place-hall.ts`, which names the moves "along its column" and "a longer Row widens its column", is rewritten for the blocks. The cost of a Row added near the Hall_Entrance is the Equipment of every later block, as the cost of a Row added before the others in a column was; the Client_Benchmark's 1,000-change update measures it (Requirement 8, criterion 3).

### Readers of the hall geometry

Decisions item 51 asks that everything that reads the hall geometry be computed again from the new arrangement and named. The table lists every module under `packages/client/src/` that reads the arrangement and what changes in it. A module that reads only per-Rack, per-Equipment, or per-Component geometry, such as `navigation/face-panel.ts`, `navigation/pick.ts`, `navigation/off-screen.ts`, `render-model/draw-set.ts`, `render-model/dim.ts`, `render-model/equipment-instances.ts`, `geometry/component-position.ts`, `renderer/highlight-layer.ts`, and `health/summary.ts`, reads positions that `placeHall` computes again and needs no code change; its tests change only where they hold a coordinate of today's arrangement (Testing Strategy).

| Module | What it reads | Change |
|---|---|---|
| `geometry/place-hall.ts` | the arrangement itself | `assignBlocks` (new `geometry/blocks.ts`), the placement of design choice 30, `GeometryOptions.racksPerRow`, `HallGeometry.blocks` and `blockAisles`, `RowPlacement.block`, `side`, `indexInBlock`, and `indexOnSide` in place of `column` and `indexInColumn`, `AisleSegment.kind`, the cross tray through every block, and `placeDecoration` over the sides of each block (below). The file header describes the blocks. |
| `geometry/place-hall.ts`, `placeDecoration` | the Rows of each column | Takes the Rows of each side of each block, so the Cold_Aisles and Hot_Aisles and their aisle signs pair only neighbouring Rows on one side of one block and never a Block_Aisle (hall-polish Requirement 5, criteria 2 to 4 and 14). Adds one Light_Fixture of the new `LightedAisleKind` `block` along the centre line of each Block_Aisle on each side of the cross aisle (hall-polish Requirement 6, criterion 1), and none along a Block_Aisle for the Rows beside it. The floor, the ceiling, and the walls cover the new `bounds`; the door stays on the spine. |
| `geometry/re-place-hall.ts` | `placeHall` and `sameData` | No code change beyond the header (above); its options now carry `racksPerRow`. |
| `geometry/link-route.ts` | the Row trays and the one `cross` tray | No code change: the cross tray still meets every Row tray at the spine, now through every block (criterion 11). The lanes keep their stability property (hall-polish Requirement 8, criterion 3). |
| `geometry/beacons.ts` | the aisle rects of each Row | No code change: the viewpoints stand on each face's aisle centre line, which is a Block_Aisle centre line for a face onto a Block_Aisle (design choice 11). |
| `navigation/navigation-controller.ts` | `entrance`, `bounds`, `decoration.door`, `clampToWalkable` | No code change: the Hall_Entrance, the Arrival_Transition behind the door, the clamp after a Layout change (Requirement 6, criterion 9), and the Overhead_View bounds read the new geometry. |
| `navigation/floor-guide.ts` | `obstacles`, `bounds` | No code change: the corner graph is built from the obstacles of the new geometry, about 220 corners for 55 Rows. |
| `navigation/next-issue.ts`, `a11y/focus-order.ts` | the Row positions of the Layout | No change: their orders follow Row positions, not blocks (decisions item 44). |
| `bench/benchmark-walk.ts` | `row.column`, `crossAisle`, `bounds` | Takes the outer end of the walked Row from `row.side` (design choice 26). The Guided_Walk captions keep their text. |
| `overlays/position-readout-model.ts` | `column`, `indexInColumn`, `crossAisle` | `columnRows` becomes the Rows of one side in hall order (block index, then `indexOnSide`), and `byHallOrder` sorts by side, block index, and `indexOnSide`. The naming of the block and of the Block_Aisle is hall-polish's (hall-polish Requirement 10, criteria 14, 19, and 20); it reads `blocks`, `blockAisles`, and `blockOfRow`. |
| `overlays/overview-map-model.ts`, `OverviewMap.tsx` | `bounds`, Rack footprints | Adds `blockOutlines(geometry)` and draws an outline and a name for each block (criteria 12 and 13; below). The view grows with `bounds`. |
| `overlays/view-link.ts` | nothing of the geometry | No code change: a View_Link holds hall coordinates, and opening it places the camera at those coordinates in the geometry of the moment, clamped into the Walkable_Area, with the named item selected (criterion 14; decisions item 50). |
| `render-model/static-hall.ts` | `aisles`, `crossAisle`, `cableTrays` | Adds the aisle strips of each Block_Aisle's two side parts; the crossing part is the cross aisle's strip. The Row signs keep their text and move with their Row. |
| `renderer/lighting.ts` | `decoration.lightFixtures`, the Rack footprints | No code change: the light field covers the new floor and the Block_Aisle fixtures. |
| `renderer/decoration-layer.ts`, `renderer/floor-guide-layer.ts` | `decoration`, Floor_Guide paths | No code change for the geometry; hall-polish adds the Block_Marks (hall-polish Requirement 28). |
| `renderer/camera.ts` | `bounds` | No code change: the far plane follows the hall's diagonal, about 135 m at the scale target. |
| `renderer/hall-renderer.ts`, `renderer/hall-change-plan.ts` | `placeHall`, `planHallChange` | Pass `racksPerRow: state.racksPerRow` in the options, and re-place when `state.racksPerRow` differs from `geometry.options.racksPerRow` (design choice 31). |

### Hall geometry interfaces for hall-polish

hall-polish draws the marks of the blocks and names them (hall-polish Requirements 5, 6, 10, and 28). It reads them from these fields of the geometry, which this spec defines and keeps stable; it draws nothing that the geometry does not hold.

- `HallGeometry.blocks`: each block's identifier, kind, Availability_Zone, Rows on each side, Row span (`rowsSpan`), floor band (`band`), outline (`outline`, the rectangle of hall-polish Requirement 28, criterion 2), and the two points where the cross aisle enters it (`crossEntries`). hall-polish places the names of hall-polish Requirement 28, criterion 4 from `outline`, `crossAisle`, and the aisle width, the Block_Tint from `availabilityZone`, and the block of the Position_Readout from `band` and the Rows.
- `HallGeometry.blockAisles`: each Block_Aisle's rectangle from wall to wall, its parts on the near side and the far side and its crossing of the cross aisle, and the two blocks it lies between, the one nearer the Hall_Entrance first (hall-polish Requirement 10, criterion 19; Requirement 5, criterion 2; Requirement 6, criterion 1).
- `AisleSegment.kind`: `shared`, `outer`, or `block`, so hall-polish tells a Cold_Aisle or Hot_Aisle (`shared`, with the `face` it already reads) from an aisle at a wall or a Block_Aisle without comparing rectangles.
- `RowPlacement.block`, `side`, `indexInBlock`, and `indexOnSide`, which replace `column` and `indexInColumn`, for the Position_Readout and the Rack-top names of the Overhead_View (hall-polish Requirement 28, criterion 12).
- `HallGeometry.crossAisle`, `entrance`, `decoration.door`, and the `cross` tray of `cableTrays`, unchanged in shape, for the Guided_Walk, the Floor_Guide, the Cooling_Units, and the Light_Fixtures.
- `blockOfRow(geometry, row)`, a lookup over `blocks`.

### Navigation and picking (Navigation_Controller, mixed)

Pure math: `facePanel(geometry, equipment, face) -> Pose` returns the camera pose that faces a panel from within Interaction_Distance, on the panel's normal through the centre of the Equipment item, with its pitch aimed at the centre of the panel and clamped to the range of design choice 12 (user decision, bugfix `low-equipment-not-visible`); `nextIssue(state, geometry, cursor)` is design choice 20; `whichFace(state, decls, equipment) -> PanelFace` tells whether a rear Component determines the Health_State (Requirement 2, criterion 8; Requirement 4, criterion 22; Introduction); `pickRay(geometry, state, ray, cameraPos) -> PickHit | undefined` is design choice 21. The impure shell applies walking with `clampToWalkable`, the hold-to-look Pointer_Look_Mode with heading and pitch (design choice 12), the held look keys and the level-view key (design choice 13), and animated-versus-instant camera moves, whose pitch follows the same rule (reduced motion, Requirement 9, criterion 5).

### Search display (client)

The backend orders and pages (design choice 24). The client holds the current term, the current page, the running list of results shown so far, the total, and the next cursor, and requests the next page through `BackendClient.search` on the more-results control (Requirement 2, criteria 11, 12). Selecting a result routes by category (design choice 23).

### Health summary, highlight, and notifications (pure + shell)

```ts
function healthSummary(state: DisplayedState, decls: ExtensionDeclarationPublic[], layersOn: ReadonlySet<string>): SummaryCounts;
function summaryHighlight(state: DisplayedState, geom: HallGeometry, pick: SummaryPick | null): HighlightSet;
function criticalNotifications(update: StateSyncUpdate, list: DataHallListState): Notification[];
```

`healthSummary` counts the Equipment of each Equipment_Kind (whatever View_Layers are on, Requirement 4, criterion 21) and the Links of each Link_Kind of an on View_Layer (Requirement 3, criteria 7, 16). `summaryHighlight` returns the Equipment or Links of the picked count's kind and Health_State, and the Overview_Map Racks that hold such Equipment or the Equipment of a Component that such a Link connects (Requirement 3, criterion 8); a second pick of the same count, the Clear_Selection_Control, and turning off the count's Link_Kind's View_Layer clear it (Requirement 3, criteria 14, 15, 22). `criticalNotifications` reads the `critical-equipment` parts of one `StateSyncUpdate`, which every client receives even for Data_Halls it does not have open (`CriticalEquipmentPart`; hall-model Requirement 8, criteria 13, 14), and never the `hall` parts, which carry only a `data-hall-health` change for a non-open Data_Hall. It emits one notification per part naming the Equipment_Kind, the entity, the Data_Hall (its region and Cloud_Connection name from the Data_Hall list), the Rack, and the reason when the update holds at most 10 such parts, and one grouped notification stating the count and the affected Data_Halls when it holds more than 10 (Requirement 3, criteria 12, 13; hall-model Choices to Confirm item 6).

### Hall_Renderer (three.js, impure)

Owns the `<canvas>`, the WebGL 2 context, the instanced meshes, the glyph atlas, and the per-frame submission. Each frame it reads the current camera and `DisplayedState`, calls `visibleComponents` and `visibleLinks` (design choice 5), and draws Racks with labels and Rack_Beacons, Equipment with a Status_LED per face and the VM_Marker on VM_Servers, drawn Components with their Health_State and labels, Links routed through the Cable_Trays at any distance, the Association_Highlights of the resolved selection, and the Health_Summary highlight. It blinks Critical indicators once per second unless reduced motion replaces blinking with static icons. On a State_Sync update it rebuilds only the instance buffers named in the `HallChangeSet` (design choice 25). The renderer is not unit-tested through WebGL; its correctness rests on the pure draw-set, geometry, selection, and health functions it reads, plus the benchmark and manual runs.

### Overlays and panels (Preact, impure)

One Preact tree over the canvas renders the Overlay_Panels and the Interactive_Mode panel content (design choice 22). The View_Layer_Control lists one row per enabled Extension that declares a View_Layer (Requirement 10, criterion 12; design choice 28). Banners (Stale_Indicator, Unavailable_Banner, Disconnected_Banner) read the Cloud_Connection_Status, the clock-offset staleness check (design choice 19), and the socket state.

**Block outlines on the Overview_Map** (Requirement 11, criteria 12 and 13). `blockOutlines(geometry)` in `overlays/overview-map-model.ts` is pure and returns one `BlockOutline` per block of `geometry.blocks`, in hall order:

```ts
interface BlockOutline {
  block: BlockId;
  rect: Rect;              // BlockPlacement.outline: a / 2 inside the side walls, a / 2 beyond the block's Row span
  label: string;           // the Availability_Zone name, or NO_AVAILABILITY_ZONE_TEXT for the Regional_Block
  labelLayout: LabelLayout; // in the cross aisle, rotated 90 degrees to run along the hall
}
```

The outline rectangle is the floor outline of hall-polish Requirement 28, criterion 2, so the map and the floor agree. It contains every cell of the block's Racks, because the cells lie within the Row span and within the sides, and no cell of another block, because the bands of two blocks do not overlap. The label is the statement of Requirement 1, criterion 3 for the Regional_Block, `NO_AVAILABILITY_ZONE_TEXT` ("No Availability Zone") of `render-model/static-hall.ts`, which the Row signs also show. `OverviewMap.tsx` draws each outline as an unfilled rectangle with a stroke of 0.1 m in the dash-dot pattern `BLOCK_OUTLINE_DASH` = "0.9 0.25 0.1 0.25", and the label as text in metres like the cell labels, centred across the cross aisle and running along the hall from `outline.minZ + a`, at the largest size up to `BLOCK_LABEL_MAX_SIZE` = 1.0 m that fits within the cross aisle less `LABEL_MARGIN` on each side and within the outline's length, on an opaque chip of the map background. The cross aisle holds no cell and no mark, because every mark stays within its Rack's width along the Row, so the label never covers a cell or a mark. Each outline carries a `<title>` with its label, which pointer Users see as a tooltip and the map's accessible description lists. The outline is told apart without color (criterion 13) by three things together: its dash-dot pattern, which no Rack_Kind outline (solid, double, dashed "0.16 0.08", dotted, thick) and no mark (the corner brackets, the chevrons, the dashed change bar "0.12 0.08", the Filter zigzag) uses; its extent, one rectangle around a whole block from side wall to side wall, where every other mark spans one Rack; and its name. At the default aisle width the outline runs 1.5 m beyond the outermost Row faces, outside the farthest mark at 0.75 m (`CHANGE_MARK_DISTANCE`). Below an aisle width of about 1.6 m it can pass between the marks; it then still differs from them by pattern and extent. hall-polish gives the outline its Block_Tint and its contrast against the map background (hall-polish Requirement 28, criterion 20). A block whose Rows hold no Rack still has its outline and name, so the map shows every block that the floor shows.

### Accessibility and the frame-rate detector

The focus manager implements design choices 10 and 13. A `Screen_Reader_Live_Region` announces focus changes, selection associations, and Component and Link focus without moving focus (Requirement 9, criteria 3, 4, 15, 16). Reduced motion comes from the OS or the Rackwalk_Settings. A pure `contrastRatio(fg, bg)` checks overlay text against its opaque background (Requirement 9, criterion 6). `fpsTrigger` is design choice 17.

### Settings

```ts
interface Settings { get(): RackwalkSettings; update(patch: Partial<RackwalkSettings>): void; }
interface RackwalkSettings {
  walkingSpeed: number;                     // 0.5 to 5 m/s, default 1.5 (design choice 27)
  reducedMotion: boolean; focusSwitchKey: string;
  componentDrawDistance: number;            // 2 to 40 m, default 10
  viewLayersOn: Record<string, boolean>;    // keyed by Extension name (design choice 28)
  reducedDetailMode: boolean;
}
```

## Data Models

The client's own types; the wire types (`LayoutAndState`, `HallChange`, `StateSyncUpdate`, `CriticalEquipmentPart`, `SearchRecord`, `DataHallSummary`, `CloudConnectionStatus`, `ExtensionDeclarationPublic`, `AssociationRel`, `WireEntity`, `WireComponent`, `Link`) are `@rackwalk/contract` and are used unchanged.

### DisplayedState

The displayed state of one open Data_Hall (Requirement 6: "the displayed state means the state that the Rackwalk_Client shows"). Keyed maps for lookup and incrementally maintained indices for relationships and memberships, so selection resolves without scanning and updates cost work proportional to their changes (design choice 25).

```ts
interface DisplayedState {
  dataHallId: DataHallId;
  layout: DataHall;
  entities: Map<EntityKey, WireEntity>;
  components: Map<ComponentKey, WireComponent>;
  links: Map<LinkKey, Link>;
  pairs: Map<string, AssociationRel>;                  // keyed by associationKind + both keys (idempotent)
  health: HallHealth;
  capabilitySet: CapabilitySet;
  connectionStatus: CloudConnectionStatus;
  racksPerRow: number;                                 // the Racks_Per_Row in effect (hall-model task 20.2; design choice 31)
  // Incrementally maintained indices:
  componentsByEntity: Map<EntityKey, Set<ComponentKey>>;
  linksByComponent: Map<ComponentKey, Set<LinkKey>>;
  pairsByItem: Map<ItemKey, { kind: KindName; other: ItemKey }[]>;   // both directions (symmetry)
  membersByGroup: Map<EntityKey, Set<ItemKey>>;        // group entity -> members (Req 5.27, 5.34)
  groupsByMember: Map<ItemKey, Set<EntityKey>>;        // member -> group entities (Req 5.20)
  version: number;
}
```

### DataHallListState and UiState

```ts
interface DataHallListState {
  dataHalls: Map<DataHallId, DataHallSummary>;
  declarations: ExtensionDeclarationPublic[];
}
interface UiState {
  currentDataHall: DataHallId | null;
  selection: Selection;
  interactive: { equipment: EntityKey; face: PanelFace } | null;
  searchPanel: { term: string; results: SearchRecord[]; total: number; cursor: SearchCursor | null };
  healthSummaryHighlight: { kind: KindName; category: "equipment" | "link"; state: HealthState } | null;
  notifications: Notification[];
  banners: { stale: ConnectionId[]; unavailable: ConnectionId[]; disconnected: boolean };
  reducedDetailOffered: boolean;
}
```

### Appearance registry, geometry, camera, and draw set

```ts
interface AppearanceRegistry {
  equipment(id: string): Appearance | undefined; component(id: string): Appearance | undefined;
  link(id: string): Appearance | undefined; overview(id: string): Appearance | undefined;
}
interface Pose { position: Vec3; heading: number; pitch: number; }        // pitch: radians, 0 level, within ±60° (design choice 12)
interface RackPlacement { transform: Mat4; frontFace: PlaneRect; rearFace: PlaneRect; beacon: Vec3; }   // beacon: mast base on the Rack top (design choice 11)
interface AisleSegment { rect: Rect; row: RowId; face: PanelFace; kind: AisleKind; }   // >= 1.2 m wide; kind below
interface Camera { pose: Pose; fovY: number; aspect: number; near: number; far: number; }
interface RenderSettings { effectiveDrawDistance: number; layersOn: ReadonlySet<string>; reducedDetail: boolean; }
function visibleComponents(state: DisplayedState, geom: HallGeometry, cam: Camera, settings: RenderSettings): ComponentKey[];
function visibleLinks(state: DisplayedState, geom: HallGeometry, cam: Camera, settings: RenderSettings): LinkKey[];
```

A kind whose `appearanceId` or `overviewAppearanceId` the registry does not provide falls back to the plain unit, plain marker, plain line, or labelled cell.

### Blocks, Rows, and aisles in the hall geometry

The types that Requirement 11 adds or changes in `geometry/place-hall.ts` and the new `geometry/blocks.ts` (design choices 29 to 31). Positions are in metres in the world frame of `vec.ts`: x across the hall, z along it, the wall behind the Hall_Entrance at z = 0.

```ts
interface GeometryOptions {
  aisleWidth: number;          // at least 1.2; default 3.0
  crossAisleWidth: number;     // at least 1.2; default 2.4
  racksPerRow: number;         // new: whole, 1 to 50, default 20; the Racks_Per_Row in effect (design choice 31)
  faceFurniture?: FaceFurnitureTable;
}

type BlockId = string & { readonly __brand: "BlockId" };   // "zone:<name>" or "regional"
type BlockKind = "zone" | "regional";
type HallSide = "near" | "far";                             // near: the smaller x, on the right of a User at the Hall_Entrance

/** The output of assignBlocks, before placement (design choice 29). */
interface BlockAssignment {
  id: BlockId;
  kind: BlockKind;
  availabilityZone: string | null;   // null exactly for the Regional_Block
  rows: RowId[];                     // in position order
}

/** One block in the geometry, in hall order (design choice 30). */
interface BlockPlacement extends BlockAssignment {
  index: number;                     // 0 at the wall behind the Hall_Entrance
  near: RowId[];                     // the Rows on the near side, in position order (indexOnSide 0, 1, ...)
  far: RowId[];
  rowsSpan: Rect;                    // x 0 to bounds.maxX; z from z_b to z_b + L_b
  band: Rect;                        // criterion 2: between the centre lines of the Block_Aisles around it
  outline: Rect;                     // a / 2 inside the side walls, a / 2 beyond rowsSpan along the hall
  crossEntries: readonly [Vec2, Vec2];  // the spine at outline.minZ and at outline.maxZ
}

/** The aisle between two neighbouring blocks (criterion 8). Neither a Cold_Aisle nor a Hot_Aisle. */
interface BlockAisle {
  rect: Rect;                        // from side wall to side wall, 1.5 a along the hall
  near: Rect; far: Rect;             // the parts on the near and the far side
  crossing: Rect;                    // the part inside the cross aisle
  between: readonly [BlockId, BlockId];  // the block nearer the Hall_Entrance first
}

/**
 * The kind of the aisle along one face of one Row: `shared` between two Rows on one side of one
 * block, `outer` at the wall behind the Hall_Entrance, at the far wall, or before the open Row band
 * of a far side that holds one Row fewer, and `block` where the aisle is the Row side's part of a
 * Block_Aisle (criterion 9).
 */
type AisleKind = "shared" | "outer" | "block";

/** Changed: `column` and `indexInColumn` are replaced by the four block fields. */
interface RowPlacement {
  id: RowId; position: number; availabilityZone: string | null;
  block: BlockId;
  side: HallSide;                    // near when indexInBlock is even (criterion 6)
  indexInBlock: number;              // the Row's order in its block, from 0, by position
  indexOnSide: number;               // floor(indexInBlock / 2); facing is -1 when it is even (criterion 7)
  facing: Facing;
  footprint: Rect; frontAisle: AisleSegment; rearAisle: AisleSegment;
  signs: readonly [RowSign, RowSign]; tray: TraySegment; racks: RackId[];
}

type LightedAisleKind = "front" | "rear" | "outer" | "cross" | "block";  // "block" is new (hall-polish Requirement 6, criterion 1)
```

`HallGeometry.aisles` still holds the front and the rear aisle of every Row, so a shared aisle appears once for each of its two Rows and a Block_Aisle part once for each Row that faces it; `HallGeometry.blockAisles` holds each Block_Aisle once. `TemperatureAisle`, `AisleSign`, `CoolingUnit`, and `Decoration` keep their shapes. A `CoolingUnit`'s `end` is `start` on the near side and `end` on the far side, as it was for the near and the far column. `RenderSettings.effectiveDrawDistance` is the stored Component_Draw_Distance, shortened while Reduced_Detail_Mode is on (design choice 16).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system, essentially a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

These properties test the pure client core and the pure backend search functions this spec adds. WebGL drawing, colours, blinking, 3D appearance, screen-reader phrasing, animation, and the frame-rate and load-time bounds of Requirement 8 criteria 1 to 3 are covered by the example, integration, and benchmark tests in the Testing Strategy. Several criteria of this spec are already written as universally quantified statements (Requirement 5, criteria 15, 16, 33, 34; Requirement 10, criteria 20, 21, 22; Requirement 11, criteria 15 to 19 and 22); the properties below carry them over. Properties 26 to 34 cover the zone blocks of Requirement 11 (revision of 2026-12-02); Properties 1 and 2 are restated for them, and Properties 8 and 21 state that their orders keep following the Row positions.

### Property 1: Hall geometry is deterministic and valid

*For all* Data_Hall Layouts, with Rows of several Availability_Zones and Rows without one, and all geometry options, Racks_Per_Row included, `placeHall` produces equal geometries on two runs and leaves the Layout unchanged; every Row, Rack, and Equipment item of the Layout appears in the geometry under its own identifier, every Equipment placement maps to exactly one Rack at the placement's Rack_Slots, and every Rack keeps its Row; every Row has a front aisle segment and a rear aisle segment, each at least 1.2 metres wide and inside the Walkable_Area bounds; and every Rack position is distinct. (Restated for Requirement 11: the property no longer assumes two columns, and its generators draw zones and Racks_Per_Row.)

**Validates: Requirements 1.1, 1.9, 11.1, 11.16**

### Property 2: Every Rack_Beacon in a Row is visible from either end

*For all* Data_Hall Layouts and geometry options, from each of the four viewpoints of every Row (the centre line of the front aisle segment and of the rear aisle segment, whether shared, outer, or the Row side's part of a Block_Aisle, 0.5 m beyond each end Rack, at the eye height of 1.6 m), some part of the light band of each Rack_Beacon in that Row is reached by a sight line that no Rack box, no other Rack_Beacon, and no Cable_Tray blocks.

**Validates: Requirements 3.3**

### Property 3: Appearance-or-plain fallback

*For all* Equipment_Kinds, Component_Kinds, Link_Kinds, and Rack_Kinds and any appearance registry, an item of the kind is built from the kind's appearance when the registry provides the kind's appearance identifier, and otherwise as the plain fallback (a plain unit labelled with the Equipment_Kind name, a plain marker labelled with the Component_Kind name, a plain line labelled with the Link_Kind name in the tooltip, or an Overview_Map cell labelled with the Rack_Kind name), and never both.

**Validates: Requirements 1.10, 1.11, 3.10, 3.19, 10.2, 10.3, 10.10**

### Property 4: Hall_Selector lists every Data_Hall, grouped by Cloud_Connection

*For all* Data_Hall lists, the Hall_Selector model contains exactly the Data_Halls of the list, each under its Cloud_Connection, with no Data_Hall omitted or duplicated, and the grouping places two Data_Halls together exactly when they share a Cloud_Connection identifier.

**Validates: Requirements 1.7**

### Property 5: Walkable clamp returns the nearest interior point

*For all* hall geometries and camera positions, `clampToWalkable` returns a point inside the Walkable_Area, equal to the input when the input is already inside, and otherwise the nearest point of the Walkable_Area to the input.

**Validates: Requirements 2.3, 6.9**

### Property 6: Search matching and ordering (backend)

*For all* sets of search records, search terms, and a current Data_Hall, the ordered matches the search route produces are exactly the records whose folded name, folded identifier, or a folded search-field value contains the folded trimmed term (and none for a term that is empty after trimming), ordered with every record whose folded name, identifier, or search-field value equals the folded term first, then the records in the current Data_Hall, then by folded name, then by folded identifier, then by record key, which makes the order total.

**Validates: Requirements 2.6, 2.10**

### Property 7: Search keyset paging partitions the ordered matches (backend)

*For all* ordered match lists and a fixed index, the first page and the successively cursor-requested pages of 100 are disjoint, appear in the order of the ordered match list, and together equal the whole ordered list, and the reported total equals the number of all matches; and *for all* index changes between two page requests, a record present and unchanged in both the index snapshot before and the one after is, relative to the cursor's sort key, neither returned on both pages nor skipped by both.

**Validates: Requirements 2.6, 2.11, 2.12**

### Property 8: Next_Issue ordering, facing, and wrap

*For all* displayed states, geometries, and cursors, `nextIssue` yields the Equipment items whose Health_State is Critical or Degraded, each exactly once across a full cycle, in order of Severity_Order and then Row, Rack, and Rack_Slot position, returning the first such item after the cursor and wrapping to the first after the last, and omitting every Healthy or Unknown Equipment item; when the cursor item is no longer Critical or Degraded or has left the Data_Hall, `nextIssue` returns the first such item that the order places after the cursor's recorded position and Health_State, wrapping to the first when none follows; and the face selected for an Equipment item is the Rear_Panel exactly when a Component whose Panel_Face is rear determines that Equipment item's Health_State and the Front_Panel otherwise, independently of which View_Layers are on. The Row order is the order of Row positions in the Layout, whatever blocks the geometry makes of the Rows (decisions item 44).

**Validates: Requirements 2.8, 4.22**

### Property 9: Search result routing by category

*For all* search records and public Extension_Declarations, selecting a result routes to the result's Equipment or Rear_Panel when the record is a Component or an entity with a Row and Rack, makes the result the Selected_Group_Entity when the record's kind is the group-entity kind of a membership Association_Kind, and otherwise shows the entity's details in an Overlay_Panel without moving the camera.

**Validates: Requirements 2.7, 2.9, 5.25**

### Property 10: Health_Summary counts

*For all* displayed states and settings of the View_Layers, the Health_Summary count for an Equipment_Kind and a Health_State equals the number of Equipment items of that Equipment_Kind in that Health_State in the current Data_Hall, and, for a Link_Kind of an Extension whose View_Layer is on, the count for that Link_Kind and a Health_State equals the number of that Data_Hall's Links of the Link_Kind in that Health_State.

**Validates: Requirements 3.7, 3.16**

### Property 11: Health_Summary highlight

*For all* displayed states and picked Health_Summary counts, the highlighted Hall_Items equal the Equipment items of the count's Equipment_Kind, or the Links of the count's Link_Kind, that have the count's Health_State, and the Overview_Map highlights equal the Racks that hold such an Equipment item or the Equipment of a Component that such a Link connects; and picking the same count again, activating the Clear_Selection_Control, or turning off the View_Layer of the count's Link_Kind leaves no Health_Summary highlight.

**Validates: Requirements 3.8, 3.14, 3.15, 3.22**

### Property 12: Critical notification grouping

*For all* State_Sync updates, when the update holds at most 10 `critical-equipment` parts, the notifications are exactly one per part, each naming the Equipment_Kind, the entity, the Data_Hall, the Rack, and the reason; and when it holds more than 10, the notifications are exactly one grouped notification stating the count and the affected Data_Halls.

**Validates: Requirements 3.12, 3.13**

### Property 13: Displayed Equipment and Rack health ignore View_Layers and draw distance

*For all* displayed states, settings of the View_Layers, and Component_Draw_Distances, the Health_State shown on each Equipment item's Status_LEDs and each Rack's Rack_Beacon, on the Overview_Map, and counted in the Health_Summary for Equipment is the Health_State the backend gives for that Equipment item or Rack, which includes its counted Components, and is unchanged by turning any View_Layer off or by changing the Component_Draw_Distance, and every Equipment item stays in the drawn set when its Extension's View_Layer is off.

**Validates: Requirements 4.21, 10.5, 10.19**

### Property 14: Association resolution matches the relationship model

*For all* displayed states, settings of the View_Layers, and selections, the set of Hall_Items that carry the Association_Highlight of each Association_Kind or Link_Kind equals the set that the Hosting_Associations, pair Association_Kind relationships, Links, and group memberships of the displayed state relate to the selection through that kind, where a kind declared by an Extension that has a View_Layer is included only while that View_Layer is on and a kind of an Extension without a View_Layer is always included; and when the selection is a Group_Entity, the highlighted set equals the members of the Group_Entity in the current Data_Hall, read from the membership index rather than from any enumeration of co-member pairs.

**Validates: Requirements 5.2, 5.3, 5.15, 5.20, 5.21, 5.22, 5.23, 5.27, 5.34, 6.13**

### Property 15: Association and Link highlight symmetry

*For all* displayed states, settings of the View_Layers, Association_Kinds or Link_Kinds, and two Hall_Items, the first Hall_Item carries the highlight of the kind while the second is the Selected_Item exactly when the second carries the highlight of the kind while the first is the Selected_Item.

**Validates: Requirements 5.16, 5.33**

### Property 16: Selection clears when its subject leaves or its layer turns off

*For all* displayed states and selections, removing from the displayed state the entity that the Selected_Item represents, the Component or Link that is the Selected_Item, or the Selected_Group_Entity clears the selection and leaves no Association_Highlight; and turning off the View_Layer of the Extension that declares the Link_Kind of a selected Link, or an Association_Kind through which Hall_Items belong to the Selected_Group_Entity, clears the selection and leaves no Association_Highlight.

**Validates: Requirements 5.13, 5.14, 5.31, 5.32**

### Property 17: State_Sync client reducer prefix-replay convergence

*For all* sequences of backend states S0 to Sn of one Data_Hall and the `hall` parts P1 to Pn between consecutive states, for every j from 0 to n, applying Pj+1 to Pn in order with `applyHallPart` to a fresh `fromLayoutAndState(Sj)` leaves that state equal to `fromLayoutAndState(Sn)`, where group memberships and pair relationships are compared as sets; a removal removes only the named record and its Health_State; and no intermediate step throws even when a part holds a reference that is not yet resolvable.

**Validates: Requirements 6.1, 6.2, 6.3, 6.13**

### Property 18: Drawn Components are the visible in-distance on-layer Components

*For all* displayed states, settings of the View_Layers, Component_Draw_Distances, and camera positions, `visibleComponents` contains every Component on a Front_Panel or Rear_Panel that is not in Interactive_Mode whose Component_Kind an Extension of an on View_Layer declares, that lies within the effective Component_Draw_Distance of the camera, and that the reference model says the camera's view can show; and every Component it returns is on an on View_Layer and within the effective Component_Draw_Distance. Occlusion between drawn Components is the GPU depth test, verified by example and benchmark, not by this property.

**Validates: Requirements 10.1, 10.16, 10.20**

### Property 19: Drawn Links are the visible on-layer Links

*For all* displayed states, settings of the View_Layers, and camera positions, `visibleLinks` contains every Link of the current Data_Hall whose Link_Kind an Extension of an on View_Layer declares and that the reference model says the camera's view can show at any distance; and every Link it returns is of an on View_Layer. Occlusion is the GPU depth test, not this property.

**Validates: Requirements 10.6, 10.17, 10.21**

### Property 20: View_Layer on/off state round-trips across receiving the Data_Hall list

*For all* sequences of turning View_Layers on and off, the on or off state of each View_Layer, keyed by its Extension name, after the Rackwalk_Client applies the stored Rackwalk_Settings on receiving the Data_Hall list again, including in a new Session, equals that View_Layer's state before, and a View_Layer with no stored state is on.

**Validates: Requirements 8.6, 10.14, 10.15, 10.22**

### Property 21: Keyboard focus order and the Focus_Switch_Key restore

*For all* displayed states and starting focus, pressing Tab in the Hall_View moves focus to the next Equipment item in Row, Rack, and Rack_Slot order, by the positions of the Layout and not by blocks (decisions item 44), keeping the same panel face, and pressing Tab on a panel in Interactive_Mode visits that panel's Components, controls, and the Links of each drawn Component, with each such Link directly after its Component; and pressing the Focus_Switch_Key to the Overlay_Panels and back returns focus to the Hall_View target that last had focus when that target is still shown.

**Validates: Requirements 9.2, 9.7, 9.8, 9.14**

### Property 22: VM_Marker is drawn exactly when the Status_LED is

*For all* VM_Servers and camera distances, the VM_Marker on a face of the VM_Server is drawn in a frame exactly when the Status_LED on that face is drawn in that frame.

**Validates: Requirements 1.6, 4.18**

### Property 23: Overlay text contrast

*For all* overlay text styles the Rackwalk_Client uses, the contrast ratio of the text colour against its opaque panel or tooltip background is at least 4.5:1.

**Validates: Requirements 9.6**

### Property 24: Low-frame-rate detector

*For all* sequences of frame timestamps with the hidden-tab intervals marked, `fpsTrigger` reports a trigger exactly when there are ten consecutive 1-second windows, counting only visible time, each with fewer than 20 frames per second, and the offer that follows is made at most once per Session.

**Validates: Requirements 8.4, 8.8**

### Property 25: Staleness is a pure function of the status and the current server time

*For all* Cloud_Connection_Status values and server times, `isStale` returns false when the last successful refresh is null, and otherwise returns true exactly when the current server time is more than the Staleness_Threshold (three Refresh_Intervals) after the last successful refresh, so the Stale_Indicator appears and clears with the passage of time and with each received status.

**Validates: Requirements 6.4, 6.8**

### Property 26: Block assignment follows the zones, the positions, and the middle

*For all* Data_Hall Layouts, `assignBlocks` returns exactly one Zone_Block for each Availability_Zone among the Rows, holding exactly that zone's Rows, and a Regional_Block exactly when some Row holds no Availability_Zone, holding exactly those Rows; the Rows of each block are in position order, ties by identifier; the Zone_Blocks are in the order of the lowest position among their Rows; with k Zone_Blocks the Regional_Block is at index ceil(k / 2), which makes it the only block for k = 0 and the last for k = 1; and the Row spans of the placed blocks follow one another along the hall in that order, from the wall behind the Hall_Entrance. The oracle groups and sorts the Rows directly, without `assignBlocks`.

**Validates: Requirements 11.1, 11.3, 11.4, 11.5**

### Property 27: The blocks partition the Rows and the floor, with a Block_Aisle between each two

*For all* Data_Hall Layouts and geometry options, each Row belongs to exactly one block; the band of each block runs from side wall to side wall and contains the footprint of every Row of the block and of no Row of another block; the bands of two blocks have disjoint interiors and together cover the floor; and between the blocks at indices b and b + 1 there is exactly one Block_Aisle, which runs from side wall to side wall, is 1.5 times the aisle width along the hall, lies between the Row spans of the two blocks, and contains no part of a Row footprint or a Cooling_Unit.

**Validates: Requirements 11.2, 11.8, 11.15**

### Property 28: Side, facing, and aisles follow the order within the block

*For all* Data_Hall Layouts and geometry options, the Row at index i of its block stands on the near side of the cross aisle when i is even and on the far side when i is odd, has the index floor(i / 2) on its side, and faces the wall behind the Hall_Entrance exactly when that index is even; two Rows with consecutive indices on one side of one block share the aisle between their facing faces, as one rectangle of kind `shared`, both faces front or both rear; and the face toward the Hall_Entrance of the first Row on each side of every block but the first, and the face toward the far wall of the last Row on each side that holds ceil(m / 2) of a block's m Rows in every block but the last, have as their aisle that side's part of the Block_Aisle, of kind `block`.

**Validates: Requirements 11.6, 11.7, 11.9**

### Property 29: A Row added at the end of its block moves no Row to the other side or turns it

*For all* Data_Hall Layouts, Racks_Per_Row values, and Rows added to the Layout whose position is higher than the position of every Row of the added Row's block, whether that block is a Zone_Block that exists, a Zone_Block of a new Availability_Zone, or the Regional_Block, every Row of the Layout before the addition keeps its side of the cross aisle and its facing.

**Validates: Requirements 11.17**

### Property 30: Every other block keeps its geometry up to one shift along the hall

*For all* Data_Hall Layouts and Rows added to the Layout at any position, with the same Racks_Per_Row and options before and after, for each block other than the added Row's block there is one distance dz such that each of the block's Rows with its Cooling_Unit, Racks, Equipment items, Row tray, and Row signs, and each aisle between two of its Rows, equals its placement before the addition moved by (0, 0, dz), within 1e-9 m.

**Validates: Requirements 11.18**

### Property 31: Every aisle and every Block_Aisle is walkable and reachable from the Hall_Entrance

*For all* Data_Hall Layouts and geometry options, every front and rear aisle segment of every Row, every Block_Aisle, and the cross aisle is at least 1.2 m wide, has no Row footprint or Cooling_Unit in its interior, and is joined to the walkway that holds the Hall_Entrance through a chain of those rectangles, each of which shares with the next an edge segment or an overlap at least 1.2 m long.

**Validates: Requirements 1.9, 11.10, 11.19**

### Property 32: Racks_Per_Row fixes the cross aisle and the side walls

*For all* pairs of Data_Hall Layouts whose Rows hold at most R Racks each, placed with the same options and the same Racks_Per_Row R, the two geometries have the same `crossAisle.minX`, `crossAisle.maxX`, `bounds.minX`, and `bounds.maxX`; each side is a + 0.6 + 0.6 R wide, a being the aisle width; every near-side Row's footprint ends at `crossAisle.minX` and every far-side Row's footprint starts at `crossAisle.maxX`; and the end aisle between the Cooling_Unit of a Row of r Racks and its side wall is a + 0.6 (R − r) wide, at least a.

**Validates: Requirements 11.20, 11.21, 11.22**

### Property 33: The cross Cable_Tray joins every Row tray through every block

*For all* Data_Hall Layouts and geometry options, the cross tray runs along the spine of the cross aisle from the centre line of the first Row band to that of the last, through every block and every Block_Aisle between, and every Row tray ends at the spine within the cross tray's extent; and *for all* Links between Components of Equipment items in Rows of two different blocks, the route of `routeLink` runs along the spine from the z of one Row tray to the z of the other.

**Validates: Requirements 10.8, 11.11**

### Property 34: Each block has one outline and name on the Overview_Map

*For all* Data_Hall Layouts and geometry options, `blockOutlines` gives exactly one outline for each block, labelled with the block's Availability_Zone name for a Zone_Block and "No Availability Zone" for the Regional_Block, whose rectangle contains every Rack cell of the block's Rows and no Rack cell of another block's Rows, and whose label lies within the cross aisle and within the rectangle.

**Validates: Requirements 11.12**

## Error Handling

The client must never mislead a User about the state of their cloud (Requirement 7). Faults fall into transport faults, backend-status faults, and malformed-data faults.

### Transport faults

- **Lost connection.** When the socket closes, the client shows the Disconnected_Banner and reconnects with the backoff of the Architecture section (base 500 ms, factor 2, cap 30 s, reset on a successful open, optional full jitter within the cap). On reconnect it repeats the open handshake, reloads the Data_Hall list and then, if the current Data_Hall is still listed, its Layout and state, replays the buffered parts, and only then removes the banner (Requirement 6, criterion 7; decisions items 7, 9). access-and-audit later overrides this with sign-in redirection when a Session ends (Introduction).
- **Failed HTTP request.** A failed Data_Hall-list or Layout-and-state fetch is retried on the same backoff; the client keeps the last displayed state and its Stale_Indicator meanwhile (Requirement 7, criterion 1). A 404 for a Layout-and-state request is treated as a removed Data_Hall (Requirement 6, criterion 11).
- **Stale fetch from rapid switching.** The client discards a fetched Layout and state whose Data_Hall is no longer current, matched through the FIFO of pending opens, so a slow response for a Data_Hall the User has left does not replace the current one.
- **Malformed server message.** A message that is not a `StateSyncServerMessage` is dropped and logged, and the socket stays open. The client distinguishes the `OpenDataHallsAck` from a `StateSyncUpdate` with the contract's `isOpenDataHallsAck`.

### Backend-status faults

The client shows what the Cloud_Connection_Status reports and nothing more: the Stale_Indicator while `isStale` holds for the Cloud_Connection, re-evaluated on each received status and on a one-second timer against the estimated server time (design choice 19; Requirement 6, criteria 4, 8); the Unavailable_Banner while the Cloud_Connection is marked Unavailable and removed when the mark clears (Requirement 7, criteria 2, 3). While read requests fail, the client keeps the last known Inventory and Power_States with the time of the last successful refresh (Requirement 7, criterion 1). None of these discard displayed data.

### Malformed or missing data

- **Unknown appearance.** A kind whose appearance the registry does not provide draws as the plain fallback (Property 3); it never fails a frame.
- **Dangling reference in an update.** The contract orders a `hall` part's changes so references resolve. The reducer applies them in that order; a reference that still does not resolve (a Component whose entity is absent, a Link whose endpoint is absent) is held out of the draw set and the panels until the referenced record arrives, rather than throwing (Property 17). A pair relationship travels only while both ends are present (wire contract), so the reducer keeps it out of the resolved associations until both ends are in the displayed state.
- **Selection subject removed.** Removing the subject of the selection clears it (Property 16).
- **Layout change moves the camera out of the Walkable_Area.** The Navigation_Controller clamps the camera to the nearest interior point (Property 5; Requirement 6, criterion 9). This includes a change that shifts a block along the hall under the camera, a change of Racks_Per_Row that moves the side walls, and a View_Link written under another arrangement (Requirement 11, criterion 14).
- **Racks_Per_Row absent, out of range, or exceeded.** `resolveOptions` uses the default of 20 for a value that is not a whole number from 1 to 50, such as a `DisplayedState` built before hall-model task 20.2 or a test fixture without the field. A Row with more Racks than Racks_Per_Row, which no hall-model Layout holds, widens both sides to fit it instead of crossing the cross aisle (design choice 31); the geometry stays valid and Properties 1, 27, 28, and 31 still hold, and only the invariant of Property 32 is given up for that Layout.
- **A zone name that looks like a block identifier.** Block identifiers carry a `zone:` prefix, so a zone named `regional` or an empty zone name is its own Zone_Block (design choice 29).

### Degraded rendering

When `fpsTrigger` reports ten consecutive 1-second windows under 20 frames per second (design choice 17), the client offers the Reduced_Detail_Mode once per Session (Requirement 8, criteria 4, 8); the User turns it on or off, and the choice is stored and applied everywhere (Requirement 8, criteria 5 to 7). WebGL 2 is required (Assumption 5); fallback-view adds the 2D view for browsers without it and the automatic offer of that view on a low frame rate.

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run` (never watch mode), Biome 2 with `noUndeclaredDependencies`, and `tsc` for types. `@rackwalk/client` joins the npm workspace; its tests live beside the code in `src/` (unit and property) and in `test/` (integration), and its shared fast-check arbitraries and fixtures live in `test/support/`. A `src/` file that is not a test imports neither `vitest`, `fast-check`, nor `happy-dom`; a pure-core `src/` file also imports neither `three` nor the DOM, so it compiles into the production bundle and passes `noUndeclaredDependencies`.

### Versions

Checked with `npm view` on 2026-11-27: `three` 0.187.0, `vite` 8.4.0, `preact` 11.2.0, `@preact/signals` 2.11.4 (peer `preact` >= 11), `@mapbox/tiny-sdf` 2.3.0, `happy-dom` 21.0.4, `axe-core` 4.14.1. The workspace pins `vitest` ^4.1.12 and `typescript` ^7.0.2 (root and backend `package.json`). `@vitest/browser-playwright` is pinned to 4.1.12 to match Vitest 4.1.12, which peers on that exact version; the latest 5.1.2 does not match. Vitest 4.1.12 accepts Vite 8. JSX uses `jsxImportSource: "preact"` in the client `tsconfig` rather than `@preact/preset-vite`, which would pull in `@babel/core`.

### Property-based tests

Each of the 34 correctness properties is one fast-check property test, at least 100 iterations, tagged `Feature: hall-view, Property {number}: {property text}`. They exercise the pure core and the deterministic reducer directly and never start WebGL or a socket. The two search properties (6, 7) are backend tests next to the search-service and route changes (design choice 24); the client cannot import `@rackwalk/backend`. Shared client arbitraries (in `test/support`):

- `arbDisplayedState` parameterised by a set of `ExtensionDeclarationPublic`, with Hosts, VMs, Hosting_Associations, Extension entities with and without Equipment, Components on both faces, Links across Rows, pair relationships, and group memberships, including Data_Halls without Hosts or VMs and Extensions with and without a View_Layer; built so references resolve, plus dangling variants for the reducer and resolution tests.
- `arbStateSequence` generates a sequence of backend states S0 to Sn and derives the `hall` parts P1 to Pn between them with a test-support diff in `packages/client/test/support` (the client cannot import the backend diff). This feeds the prefix-replay convergence property (17). The oracle for each prefix is `fromLayoutAndState(Sn)`. Because `applyHallPart` mutates the state it is given (design choice 25), each prefix starts from its own fresh `fromLayoutAndState(Sj)`, and a test that compares a state before and after a part clones the state before applying it.
- `arbCamera` and `arbGeometryOptions` for the geometry (1), beacon visibility (2), clamp (5), and draw-set properties (18, 19). `arbCamera` draws pitches within ±60°, with 0 often (bugfix `low-equipment-not-visible`). The draw-set oracle is a reference predicate over frustum containment of the pitched camera, the effective Component_Draw_Distance, and the rear-face test.
- `arbViewLayerSequence` for the settings round trip (20), and frame-timestamp and status arbitraries for the detector (24) and staleness (25) properties.
- For the zone blocks (Properties 1, 2, and 26 to 34), in `test/support/arb/geometry.ts`:
  - `arbDataHallLayout` draws its Rows' zones from more names than today's `zone-a`, `zone-b`, and `zone-c` (up to five zones, so k runs from 0 to 5 and both parities of ceil(k / 2) occur), keeps null zones often, and gains a `zoneOrder` choice between zones interleaved by position (today's draw, where the Rows of one zone need not have neighbouring positions, as the Layout_Mapper's added Rows are; decisions item 43) and zones listed one after the other, as a Layout_Definition lists them. Blocks of one Row, of an odd count, and of an even count all occur, and a far side with one Row fewer is common.
  - `arbGeometryOptions` gains `racksPerRow`, present or omitted, drawn from 1 to 50 with 20 and 50 often, and values below 1, above 50, and fractional that `resolveOptions` replaces by 20.
  - `arbPlacementInput()` draws a Layout and a Racks_Per_Row at least as large as its longest Row, which Properties 29, 30, and 32 need, because the defensive widening of design choice 31 would otherwise move the side walls.
  - `arbAddedRow(layout, mode)` draws one Row to add, with a fresh identifier, one to `Racks_Per_Row` Racks, and an Availability_Zone that is a zone of the Layout, a new zone, or none; `mode: "end-of-block"` gives it a position above every Row of its block, shifting no other position (Property 29), and `mode: "any"` gives it any position, shifting the Rows at and after it by one, as a Layout_Definition may (Property 30). Both keep positions whole and distinct.
  - `arbLayoutPair(racksPerRow)` draws two independent Layouts whose Rows fit within one Racks_Per_Row, for Property 32.
  - `arbFloorSample` takes the Block_Aisles as walkways besides the aisle segments and the cross aisle.

  `arbLayoutAndState` in `test/support/arb/hall-state.ts` already draws `racksPerRow` and fills Rows of at most that many Racks; it passes that value on as `LayoutAndState.racksPerRow` once hall-model task 20.2 adds the field, so the declared draws of `arbDataHallLayout` place with the value that the backend would send. The oracles of Properties 26 and 30 are written in the test without `assignBlocks` or `placeHall`: Property 26 groups and sorts the Rows directly, and Property 30 compares each block's placements before and after by the translation that its first Row's footprint gives.

### Tests and baselines that hold today's arrangement

The zone blocks move Rows on purpose, so every test that states the two-column arrangement, a coordinate of it, or a digest of it changes with the geometry. The list below was found by searching `packages/client/src` and `packages/client/test` for `column`, `indexInColumn`, `crossAisle`, `nearColumnEnd`, hard-coded coordinates, and the baseline files.

- **Statements of the two columns, to restate for the blocks:**
  - `src/geometry/place-hall.test.ts`: "lays the Rows out in two columns around one cross aisle", the facing test, the Cable_Tray test, and the default-options test, whose cross aisle position and floor size follow `nearColumnEnd`.
  - `src/geometry/place-hall.validity.property.test.ts`: the column order and `indexInColumn` checks, which become the side and `indexOnSide` checks of Property 28, and `checkAisles`, which gains the Block_Aisles.
  - `src/geometry/place-hall.room.test.ts`: the Cooling_Unit end by `placement.column`, which becomes `side`, and the one cross Light_Fixture, joined by the Block_Aisle fixtures.
  - `src/geometry/place-hall.cooling.property.test.ts`, `place-hall.decoration.property.test.ts`, `place-hall.clamp.property.test.ts`, and `place-hall.agreement.property.test.ts`: their walkways gain the Block_Aisles, the end-aisle width becomes a + 0.6 (R − r), and the Cold_Aisle and Hot_Aisle pairs are those of one side of one block (hall-polish Properties for Requirements 5 and 6, which hall-polish restates).
  - `src/geometry/re-place-hall.test.ts`: its edits that widen a column become edits that shift later blocks, plus a change of `racksPerRow` that moves the frame.
  - `src/geometry/link-route.test.ts`: "lays out the four Rows in two columns" and the routes between columns and in the same z band of both columns become routes between the two sides of one block and between blocks.
  - `src/geometry/beacons.test.ts` and `beacons.decoration.test.ts`: the viewpoint coordinates and the hall cases with wide aisles, which gain faces onto Block_Aisles.
  - `src/bench/benchmark-walk.test.ts`: the cases "in the near column" and "in the far column", which become the near and the far side, and the cross-aisle leg, which runs through the Block_Aisles.
  - `src/overlays/position-readout-model.test.ts` and `PositionReadout.test.ts`: the cross-aisle and end-aisle cases built on columns.
  - `src/overlays/overview-map-model.test.ts` and `OverviewMap.test.ts`: the view box, which grows with the fixed side widths, and new cases for the block outlines.
  - `test/low-equipment-visible.preservation.property.test.ts`: the checks that `column` and `indexInColumn` and the cross aisle width are preserved, which become `block`, `side`, `indexInBlock`, and `indexOnSide`, and the Hall_Entrance on the cross aisle.
  - `test/support/fixed-hall.ts` and `test/support/arb/geometry.test.ts`: the fixture halls and the arbitrary checks, which gain zones and `racksPerRow`.
- **Hard-coded coordinates, to recompute:** `src/navigation/pick.test.ts`, `src/navigation/off-screen.test.ts`, `src/navigation/navigation-controller.test.ts`, `src/navigation/face-panel.test.ts`, `src/render-model/draw-set.test.ts`, `src/render-model/component-instances.test.ts`, `src/render-model/static-hall.test.ts`, `src/renderer/highlight-layer.test.ts`, `src/renderer/hall-change-plan.test.ts`, and `src/renderer/floor-guide-layer.test.ts` hold camera positions or expected points in today's arrangement. Most build a one-Row or two-Row hall; with a Racks_Per_Row of their own their Racks move along x to the fixed side widths, and the expected points follow. Each is checked and updated where its numbers move.
- **Digest baselines, to re-record once:** `test/support/low-equipment-baseline.json` (by `test/low-equipment-visible.preservation.property.test.ts`) and `test/support/component-labels-baseline.json` (by `test/component-labels-and-markers.preservation.property.test.ts`) hold SHA-256 digests of geometry outputs. Their `about` texts allow a re-record for a change that moves Racks on purpose, as hall-polish did for the Cooling_Units. Each is re-recorded once with `RACKWALK_RECORD_BASELINE=1` after the block geometry lands, and the `about` text names this revision.
- **Browser suites, run on demand:** `test/browser/hall-patterns.browser.ts`, `draw-calls.browser.ts`, `see-through.browser.ts`, `hall-shading.browser.ts`, and `keyboard-focus.browser.ts` place cameras in fixed halls; their camera poses are checked against the new geometry when the suite is next run.

### Example tests for the zone blocks

- `assignBlocks` for k = 0, 1, 2, and 3 Zone_Blocks with and without a Row without an Availability_Zone, including the example of design choice 30, and a zone named `regional`.
- The default widths: a 4.5 m Block_Aisle, 15.6 m sides, a 33.6 m wide floor, and the Hall_Entrance on the spine half an aisle from the near wall.
- The Overview_Map outline style differs from every Rack_Kind outline stroke and every mark path style (Requirement 11, criterion 13), and the Regional_Block's label is "No Availability Zone".
- A View_Link written under the two-column arrangement opens at its coordinates in the block geometry, clamped into the Walkable_Area, with its item selected (Requirement 11, criterion 14).
- A `racks-per-row` change re-places the geometry and moves the side walls, and a `DisplayedState` without the value places with 20.

The model-based properties (14, 17, 18, 19) compare the implementation against a plain reference model. The symmetry property (15) checks both selection directions. The round-trip properties (7, 20) compose an operation with its inverse or its repeat.

### Unit and example tests

For behaviour that does not vary meaningfully with input, in the Node environment (pure) or under happy-dom for DOM (each such file opts in with a `// @vitest-environment happy-dom` docblock): the open/ack/replay flow of the transport against a fake socket, including the empty first open, the FIFO ack matching, and the discard of a stale fetch (startup and reconnection flows; Requirement 6, criterion 12); the reconnection backoff schedule and the reload-before-remove-banner order (Requirement 6, criteria 5 to 7); Front_Panel and Rear_Panel content for a VM, a Host, and an Extension item, including the recorded reason and the Component list (Requirement 4); the Association_Panel contents and the Go_To_Control (Requirement 5); the View_Layer_Control listing one row per Extension that declares a View_Layer (Requirement 10, criterion 12; design choice 28); banner show and remove on Cloud_Connection_Status changes and the removed-Data_Hall message (Requirements 6, 7; design choice 18); the Reduced_Detail_Mode offer once per Session and its indicator (Requirement 8, criteria 4, 7, 8); the Keyboard_Help listing and the no-keyboard-trap structure (Requirement 9, criteria 9, 10); and the Screen_Reader_Live_Region announcement contents (Requirement 9, criteria 3, 4, 15, 16).

### Accessibility tests

Component tests under happy-dom assert the ARIA structure, the live-region wiring, the focus order (Property 21 at the DOM level), and reduced-motion behaviour, and run `axe-core` against the rendered overlays for WCAG checks that do not need real layout. The overlay contrast (Property 23) is a pure test over the opaque palette. Checks that need real CSS layout and cross-browser behaviour (the keyboard trap under a real tab ring, focus visibility) are a small Vitest browser-mode suite with the Playwright provider (`@vitest/browser-playwright` 4.1.12), run on demand rather than in the default `vitest run`.

### Performance: the Benchmark_Walk and the owed measurements

Requirement 8's frame-rate and load-time bounds are measured, not property-tested. The client benchmark runs against a backend started in-process from the backend bench entry with the Compute and fixture Extensions at `FIXTURE_SCALE_COUNTS`, serving the built client, so the fixture kinds draw in the plain fallback appearances (design choice 26). It drives the fixed Benchmark_Walk path of design choice 26 and reports per-60-second-window averages and the slowest window. It measures:

- **Requirement 8, criterion 1** at least 30 frames per second over each 60 consecutive seconds of the Benchmark_Walk, at the full scale target, with every View_Layer on and the Component_Draw_Distance at its default, on the Reference_Hardware (the owed Reference_Hardware walk and the walk with the fixture or generic Racks).
- **Requirement 8, criterion 2** a navigable Hall_View within 15 seconds over a 50 Mbps connection, re-measured against hall-model's measured response (about 122 MB of JSON, 5.3 MB as gzip, within 8 seconds from the backend; decisions item 40). A one-off client-side measurement on an Intel Core i7-6820HQ (below the Reference_Hardware) decoded the scale-target response in about 0.4 s to gunzip, 0.05 s to UTF-8, 0.9 to 1.0 s to `JSON.parse`, and 0.6 to 0.9 s to build the client indices, about 2 s of decode after roughly 0.85 s of transfer at 50 Mbps, which leaves the rest of the 15 seconds, after the backend's up-to-8-second response, for building the GL buffers and the first draw. The benchmark confirms the end-to-end time on the Reference_Hardware before the figure is relied on.
- **Requirement 8, criterion 3** up to 1,000 changed Hall_Items shown within 1 second of receipt: the benchmark applies a 1,000-change update to a loaded Data_Hall and measures the reduce-and-draw time, which the incremental reducer and the change-set rebuild keep proportional to the changes (design choice 25). This is an integration measurement, not a property.

The benchmark plan also closes the remaining `rendering-spike.md` "Not Yet Measured" items: the Reference_Hardware walk, the walk with the fixture or generic Racks, a 1,000-change update during the walk, the other browsers (Edge, Firefox, Safari), a run with Links drawn as simple lines and anti-aliasing dropped (what the Reduced_Detail_Mode gains, and spike finding 5 about Link cost), and a run without culling (what the view cull gains). The spike folder is deleted once these are done, as its README states. The bounds of Requirement 8 keep their text and are measured again on the block geometry, because the floor at the scale target grows along the hall by up to 8.7 m for 55 Rows in four blocks, while its width at Racks_Per_Row 20 stays 33.6 m (design choice 30; decisions item 51). The Client_Benchmark of hall-polish Requirement 27 runs the Benchmark_Walk of design choice 26 on that geometry.

### Why not property-based everywhere

The 3D output, colours, blinking, animation, and screen-reader phrasing are visual or textual and have no universal input/output relation to assert; they are example-tested or verified by eye and by `axe-core`. Occlusion is the GPU depth test, measured and example-tested, not property-tested (Properties 18, 19). The frame-rate and load-time bounds are measured on real hardware. Transport, socket, and reconnection behaviour is integration-tested with fakes. The properties concentrate on the pure logic where generated input reveals edge cases.
