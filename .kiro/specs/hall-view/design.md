# Design Document: hall-view

## Overview

hall-view is the Rackwalk_Client: the browser application that draws each Data_Hall in 3D, lets Users walk the front and rear aisles, reads health at a glance, inspects Equipment and Components through read-only Front_Panels and Rear_Panels, selects Hall_Items and Group_Entities, and keeps everything current from the backend's State_Sync. It is the second Rackwalk spec and the first code in `packages/client` (`@rackwalk/client`). It consumes the hall data that hall-model defined and that `@rackwalk/contract` types (hall-view Dependencies, items 1 to 11), unchanged, and never redefines those types or wire messages.

This spec needs a small number of additive backend and contract changes, collected in "Backend and contract changes this spec requires" at the end of the Architecture section. They are: moving search ordering and paging to the search route (so a short term at the scale target returns the first 100 results and a count within one second, which the client cannot do from a full response, decisions item 31), and serving the built client assets from the Rackwalk_Backend. hall-view adds no new Inventory, Layout, or Health behaviour.

The design rests on five ideas:

1. **A pure client core, an impure shell.** The selection and association resolution, the Health_Summary counting and highlight, the Critical notification grouping, the navigation math (walkable clamping, panel facing, Next_Issue ordering), the hall geometry (Rows and Racks to world coordinates), the draw-set decisions (Component_Draw_Distance and view culling), the picking math, the staleness check, and the low-frame-rate detector are pure functions of their inputs, with no WebGL, DOM, socket, or clock. The State_Sync client reducer is the one exception: it is deterministic and does no I/O, but it mutates the displayed state it is given (design choice 25). This makes the model-based properties that `requirements.md` states (Requirement 5, criteria 15, 16, 33, 34; Requirement 10, criteria 20, 21, 22) and the reducer, counting, clamping, and detector properties directly testable with fast-check, and it keeps per-frame work small because the renderer reads a prepared scene rather than deriving it.

2. **One displayed state, advanced in place, with a change set.** The client holds a `DisplayedState` per open Data_Hall: the Layout, the entities, Components, Links, pair relationships, group-membership indices, and Health_States, as the wire carries them, in keyed maps with incrementally maintained indices. It is built from the HTTP Layout-and-state response and then advanced in place by State_Sync `hall` parts through a reducer that applies the contract's fixed change order to the state and returns a change set naming exactly the Racks, Equipment, Components, Links, relationships, and memberships it touched. The renderer rebuilds only the affected instance buffers, and the overlays update only the affected signals, so a 1,000-change update costs work proportional to the changes, not to the 130,000-item Data_Hall (Requirement 8, criterion 3). Every change replaces a keyed record whole or removes it, which makes the ack-time replay safe.

3. **Appearances by identifier, with a plain-unit fallback.** The renderer holds an appearance registry keyed by the appearance identifiers that Extension_Declarations carry (`appearanceId`, `overviewAppearanceId`, hall-model Requirement 8, criterion 23). A kind whose appearance the registry provides is drawn in that appearance; one whose appearance it does not provide is drawn as a plain unit, plain marker, plain line, or labelled Overview_Map cell (Requirement 1, criteria 10, 11; Requirement 3, criteria 10, 19; Requirement 10, criteria 2, 3, 9, 10). The Compute_Extension's appearances (`compute-host-server`, `compute-vm-server`, `compute-host-rack`, `compute-vm-rack`, from `packages/backend/src/extensions/compute.ts`) are registered by the client's Compute client part; later Extension packages register theirs.

4. **The renderer draws only what the camera's view can show.** The rendering spike (`.kiro/specs/hall-view/rendering-spike.md`) met the frame-rate bounds only while it skipped Racks outside the camera's view and rear-face Components turned away from it, and the requirements define drawing by what the camera's view can show (Introduction; Requirement 10, criteria 20, 21; decisions items 35, 36). The renderer culls per frame against the view frustum and against rear-face orientation, which may work per Rack and conservatively because what lies outside the view or behind the opaque Rack body does not appear anyway, while the Component_Draw_Distance test and the View_Layer test are exact per Component. Occlusion between drawn things is left to the GPU depth test.

5. **Overlays as a small DOM layer.** The Overlay_Panels and the Interactive_Mode panel content are plain DOM over the WebGL canvas, built with Preact 11. Their text sits on opaque panel and tooltip backgrounds, so its contrast (Requirement 9, criterion 6) does not depend on the 3D scene behind it, and they take part in the keyboard focus model (Requirement 9). The 3D canvas and the DOM overlays share one `UiState` of reactive signals.

### Scope and non-goals

In scope: everything in `requirements.md` Requirements 1 to 10.

Out of scope here (owned by other specs, per the Requirements Introduction): the Inventory, Layout, Health model, and the backend side of live updates (hall-model); sign-in, Sessions, Roles, Cloud_Identities, and the Audit_Log (access-and-audit); all Operations and the Operation controls on panels (vm-operations); Cloud_Connection management, the Production_Adapters, and Layout_Definition and Topology_Definition files (administration); the 2D Fallback_View and the low-frame-rate offer of it (fallback-view); and the concrete Network_Extension and Generic_Extension declarations (network-topology, generic-resources). hall-view draws and searches those Extensions' kinds through the generic criteria, so they need no change here.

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

4. **Hall geometry is a pure function of the Layout and the options.** `placeHall(dataHall, options)` maps each Row and Rack to world coordinates. Because the geometry is a function of the Layout alone, a State_Sync Layout change re-places only the changed Rows and Racks, and the camera is re-clamped into the Walkable_Area (Requirement 6, criterion 9). The concrete dimensions and arrangement are design choice 11. (bugfix `component-labels-and-marker-overlap`) The options can carry a face furniture table (`GeometryOptions.faceFurniture`), and the Components of each Equipment face fill that face's Component area from `geometry/face-layout.ts`: the widest u-interval inside the edge margins (`EDGE_MARGIN`, 12 mm) that no face furniture uses, each furniture piece widened by `COMPONENT_CLEARANCE` (6 mm), by `COMPONENT_GRID_HEIGHT_SHARE` (0.8) of the face height. `componentArea`, `cellPoint`, `cellRect`, and `cellAt` in `geometry/component-position.ts` lay the Component grid over that area, with `componentGrid` using the area's aspect, and `componentPosition` is the one source that the draw set, picking, highlights, Link routes, and tooltips read. The Hall_Renderer places the hall with the same table that the Component layer draws with, measured from the glyph atlas, and re-places a hall's geometry when the declarations change. Without a table, the default table (`DEFAULT_FACE_FURNITURE`) reserves only the Compute furniture of design choice 14.

5. **The draw set is computed by pure predicates, culled per frame.** `visibleComponents(state, geom, cam, settings)` and `visibleLinks(state, geom, cam, settings)` return the Component and Link keys the renderer submits. Frustum containment and the rear-face orientation test may be conservative and work per Rack, because a Rack outside the view or a rear face turned away does not appear. The Component_Draw_Distance test and the View_Layer test are exact per Component: the distance from the camera to each Component is compared to the effective Component_Draw_Distance, realised as a per-instance distance test in the vertex shader so a Component beyond the distance never appears (Requirement 10, criterion 20). Occlusion between drawn things is the GPU depth test. `visibleLinks` applies no distance test (Requirement 10, criterion 6). (bugfix `component-labels-and-marker-overlap`) `visibleComponents` takes each Component's position from the Component area of its face (design choice 4) through `componentArea` and `cellPoint`, so the draw set, the picking of `pickComponent`, and the drawn markers agree.

6. **Reduced_Detail_Mode is a render setting, not a state change.** It shortens the effective Component_Draw_Distance and draws Links as simple lines without changing the stored Component_Draw_Distance (Requirement 10, criterion 9; decisions item 23). Only the User turns it on or off, and the choice is stored and applies to every Data_Hall (Requirement 8, criteria 5 to 7). The concrete reductions are design choice 16.

7. **One WebSocket, buffered open.** The client keeps one State_Sync socket and reports its whole open set in each `OpenDataHallsMessage` (not a delta), so switching to the Fallback_View keeps a Data_Hall open (decisions item 10; fallback-view Requirement 3, criterion 2). It opens the socket first, acks gate the fetches, and buffered parts replay onto each fetched response (startup and reconnection flows above).

8. **Rackwalk_Settings in the browser.** Until access-and-audit, the settings live in `localStorage` under one versioned key, behind a `Settings` interface that access-and-audit replaces with a backend-backed store (decisions item 38). The ranges are design choice 27.

9. **The Compute client part lives in the client package.** The Compute_Extension's backend module is `packages/backend/src/extensions/compute.ts`, so it has no `extension-compute` package of its own. Its client part (the `compute-*` appearances and the VM_Marker) lives in `packages/client/src/extensions/compute/`, mirroring the `extension-<name>/src/client/` layout that the steering fixes for other Extensions. A future Extension ships its client part in its own package, and the client loads it through the same appearance-registry interface.

10. **Keyboard focus model.** The client holds one focus manager. The Focus_Switch_Key (default F6, configurable) toggles focus between the Hall_View and the Overlay_Panels and restores the last focused Hall_View target on return (Requirement 9, criteria 7, 8). The Interactive_Mode panel DOM belongs to the Hall_View focus region, not to the Overlay_Panels, so the Focus_Switch_Key leaves a panel the User is reading. The full keyboard map is design choice 13. No Overlay_Panel or Hall_View interaction traps focus (Requirement 9, criterion 10).

11. **Concrete hall geometry.** At real-world scale a Rack is 0.6 m wide, 1.2 m deep, and 2.0 m tall; the Rack body is opaque, which the per-Rack cull relies on. A Rack has `slotCount` Rack_Slots (`layout.ts`), so one Rack_Slot is `2.0 / slotCount` m tall and an Equipment item of height `h` occupies `h` consecutive slots. A Data_Hall is laid out in columns of Rows with one cross aisle, as the spike's two columns of 16 Rows plus one Row without an Availability_Zone were. Rows run along the x axis. Racks stand side by side along a Row in `position` order (`Row.racks`), so a Row of up to `Racks_Per_Row` Racks is up to `20 * 0.6 = 12 m` long. Rows alternate their facing so that neighbouring Rows share a front-to-front aisle and a back-to-back aisle: a shared aisle is 3.0 m wide, and the outermost aisle of a column and the end aisle between a column's outer end and the side wall are also 3.0 m, all set by the one default aisle width `DEFAULT_AISLE_WIDTH` of `placeHall` (user decision, bugfix `low-equipment-not-visible`; this replaces the 1.2 m of decisions item 11). The reason is the camera: with an eye height of 1.6 m and a 60° vertical field of view, a level camera sees a Rack face from a distance d only down to 1.6 − d × tan 30°, so 1.2 m aisles left every Rack_Slot below about 0.91 m out of view from every walkable point while the camera had no pitch. From 1.6 / tan 30° ≈ 2.77 m the level view reaches the floor at the Rack face, and a 3.0 m aisle lets the camera stand that far back while staying within the 3 m Interaction_Distance, so a User sees a whole Rack face at once. The same bugfix gives the camera a pitch (design choice 12), with which the lower Rack_Slots are also in view from nearer the face. The 3.0 m width satisfies the 1.2 m minimum of Requirement 1, criterion 9, which `placeHall` keeps as the lower limit of an explicit aisle width. With a Row pitch of about 4.2 m (1.2 m depth plus 3.0 m aisle), 33 Rows in two columns (17 in the larger column) need a floor of about 32.4 by 74.4 m, against about 28.8 by 42.0 m with 1.2 m aisles: about 1.77 times deeper and about twice the area. The rendering spike measured a floor of 30.4 by 53.2 m, so the frame-rate target of Requirement 8 is to be measured again on the larger floor with the existing bench. A Rack_Beacon is a mast of radius 0.075 m standing on the centre of each Rack top from 2.0 m to 2.6 m, with its light band and its Health_State icon from 2.45 m to 2.6 m. The Cable_Trays have their bottom at 2.8 m, above every beacon, and run along each Row and across the cross aisle between columns (Requirement 10, criterion 11; decisions item 22). Requirement 3, criterion 3 is checked from four viewpoints per Row: the centre of the front aisle and the centre of the rear aisle, each 0.5 m beyond either end Rack, at the eye height of 1.6 m. A viewpoint lies 2.1 m to the side of the Row's centre line (half the 1.2 m Rack depth plus half the 3.0 m aisle), so the sight line to a beacon on that centre line enters the Rack footprint, 0.6 m from the centre line, 1.5 / 2.1 ≈ 0.71 of the way along its length, at a height of 1.6 + 0.71 × (h − 1.6) for a beacon point at height h. For the bottom of the light band at 2.45 m that is about 2.21 m, which clears the 2.0 m Rack tops, and since every sight line rises from 1.6 m to at most 2.6 m, none reaches the trays at 2.8 m. Nearer beacons hide a farther one only in part: seen from the aisle, each farther beacon sits at a smaller side angle, so the edge of its light band on the side away from the viewer stays uncovered. Property 2 checks this with ray tests from those viewpoints against the Rack boxes, the other beacons, and the trays. Row signs stand at both ends of each Row at eye height (Requirement 1, criterion 3).

12. **Hall_Entrance and Pointer_Look_Mode.** The Hall_Entrance is on the cross aisle at the near end of the Data_Hall, at camera height 1.6 m, facing along the cross aisle toward the far wall, so the first view looks down the aisle between the two columns and every aisle is reachable by walking from it (Requirement 1, criteria 8, 9). Pointer_Look_Mode is a hold-to-look mode: while the User holds the right pointer button the pointer movement rotates the camera, and releasing it leaves the mode. It does not use the browser Pointer Lock API, so Escape stays free for leaving Interactive_Mode and clearing the selection (Requirement 4, criterion 7; Requirement 5, criterion 13), which Pointer Lock would otherwise consume. **Pitch** (user decision, bugfix `low-equipment-not-visible`): the camera pose has a pitch as well as a heading, in radians, 0 level and positive up, clamped to ±60° (`PITCH_LIMIT`). In Pointer_Look_Mode horizontal pointer movement turns the heading and vertical movement tilts the pitch, both at 0.003 rad per pixel, moving the pointer up looking up (Requirement 2, criterion 2). The look keys of design choice 13 tilt it from the keyboard. At −60° the lower edge of the view is straight down, so a steeper pitch would show nothing more, and the forward direction keeps a horizontal part of at least 0.5, so the heading stays defined. Walking moves along the floor by the heading only, and the Overview_Map marker shows the heading only (Requirement 2, criteria 1 and 4). The Hall_Entrance and the Benchmark_Walk are level. Every move that faces a panel (`facePanel`: the Go_To_Control, search results, the Next_Issue_Control, the Rear_Panel control of the details, Tab, and the face-the-other-panel key) aims the camera at the centre of that panel, so the panel is in view in any Rack_Slot; with 3.0 m aisles the pose stands 1.5 m from the face, and the pitch runs from about −46.5° for Rack_Slot 1 of 48 to about +14° for Rack_Slot 48. The clamp after a Layout change, walking, and the Overview_Map click keep the pitch (Requirement 6, criterion 9). Animated camera moves interpolate the pitch with the position and, under reduced motion, place it at once, as for the heading (Requirement 9, criterion 5). No hall-view criterion fixes a level camera, so the pitch needs no change to `requirements.md`. **Sideways_Scroll** (user decision, 2026-11-30, decisions item 41): a sideways scroll over the canvas, such as a two-finger sideways swipe on a touchpad or a tilt of the mouse wheel, turns the camera without Pointer_Look_Mode (Requirement 2, criterion 14). The `wheel` handler reads `deltaX` only: a positive `deltaX` turns right and a negative one turns left. It converts `deltaX` by its `deltaMode` to Scroll_Pixels (pixels as given, lines × 16, pages × the canvas width) and turns the heading by `LOOK_RADIANS_PER_PIXEL` (0.003 rad) per Scroll_Pixel, the same angle per pixel as Pointer_Look_Mode. It calls `preventDefault` only on a wheel event that turns the camera, so a wheel event with a `deltaX` of 0 keeps its default. A wheel event with `ctrlKey` set, which is how browsers report a pinch or Ctrl+wheel zoom, is left to the browser and does not turn. `deltaY` is unused. The canvas registers its `wheel` listener with `{ passive: false }`, since a passive listener cannot call `preventDefault`, and the canvas and the page root carry `overscroll-behavior: none`, so a sideways swipe does not navigate the browser back or forward. The turn goes through the Navigation_Controller's `turnBy(radians)` entry point, which turns the heading at once outside Pointer_Look_Mode and is separate from `look(dx, dy)`, which still does nothing outside Pointer_Look_Mode.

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

26. **Benchmark harness, the Benchmark_Walk path, and owed measurements.** The Network_Extension and the Generic_Extension are specs 7 and 8 and are not built when hall-view is, so the client benchmark runs against a backend started in-process from a backend bench entry with the Compute_Extension and the fixture Extension (`packages/backend/test/support/fixture-extension.ts`) at `FIXTURE_SCALE_COUNTS`, which builds one Data_Hall at the full scale target (as `packages/backend/bench/hall-data.perf.ts` already does), serving the built client. The fixture kinds have no client appearances, so they draw in the plain fallback appearances, which is the heaviest text case. network-topology and generic-resources re-run the benchmark with their real appearances. The Benchmark_Walk path is fixed here over the geometry of design choice 11: start at the Hall_Entrance; walk the front aisle of a Row full length; cross to the rear aisle of that Row and walk it at 0.6 m from the rear faces (within Interaction_Distance of the Rear_Panels); walk the cross aisle under the Cable_Trays between the two columns; stop in front of the Rack whose Equipment holds the most Components, on the face that holds them, for two seconds; return along an outer aisle to the start. Speed is 1.5 m/s, the camera faces along the path, the loop is at least 60 s, the first 30 frames are a warm-up and excluded, and the clock pauses while the tab is hidden. The harness reports the average of each 60-consecutive-second window and the slowest window (Requirement 8, criterion 1). Beyond the owed spike items that decisions items 36 and 37 already name (the Reference_Hardware walk, the walk with the generic or fixture Racks, a 1,000-change update during the walk, and Edge, Firefox, Safari), the plan adds the two remaining "Not Yet Measured" items of `rendering-spike.md`: a run with Links drawn as simple lines and anti-aliasing dropped (to measure what the Reduced_Detail_Mode gains and to test spike finding 5 about Link cost) and a run without culling (to measure what the view cull gains).

27. **Rackwalk_Settings ranges.** The Component_Draw_Distance ranges from 2 to 40 m (default 10, the default of the glossary). The 2 m minimum keeps the Components of the Rack in front of the camera drawn while the User stands at a panel within the 3 m Interaction_Distance. The 40 m maximum is about the length of the longest aisle in the geometry of design choice 11; a longer distance would draw Components too far away to read (spike finding 8 puts a 9 mm label under 1 pixel at 10 m) and would add GPU work. Requirement 8, criterion 1 is measured at the default of 10 m, and a User who sets a longer distance and gets a low frame rate is offered the Reduced_Detail_Mode (decisions item 27). The walking speed ranges from 0.5 to 5 m/s (default 1.5, Requirement 2, criterion 1); the Focus_Switch_Key and the reduced-motion and Reduced_Detail_Mode flags have no range. A View_Layer absent from `viewLayersOn` starts on.

28. **View_Layer state keyed by Extension name; Extensions without a View_Layer.** `viewLayersOn` is keyed by the Extension name (`ExtensionDeclarationPublic.name`), which is stable, not by the View_Layer display name, which is not. `viewLayer` is optional in the public declaration, and the Compute_Extension and the Generic_Extension declare none (`extension.ts`; decisions items 37, 64). The kinds of an Extension without a View_Layer are always shown and never filtered by a View_Layer, so the Hosting_Association highlight (Requirement 5, criteria 2, 3) and the Compute Equipment are unaffected by any View_Layer toggle. The View_Layer_Control lists only Extensions that declare a View_Layer (Requirement 10, criterion 12).

### Backend and contract changes this spec requires

These are additive and listed here in one place.

- **Contract (`packages/contract/src/wire.ts`).** Add to the search route the query parameters for the current Data_Hall and the continuation cursor, and give `SearchResponse` a `total` count and an optional next-cursor. Add a `SearchCursor` type (the sort key described in design choice 24) and the pure comparison and paging helpers if both sides need them; the ordering and paging run on the backend, so the helpers live in `@rackwalk/backend` unless the client later needs them, in which case they move to `@rackwalk/contract`. `foldForSearch` stays in the backend and is reused for the "equals the term" comparison.
- **Backend search (`packages/backend/src/search/search-service.ts`).** Add the ordering of Requirement 2, criterion 10 (equals-the-term first, then current Data_Hall, then folded name, folded `providerId`, then record key as the total-order tie-break) and keyset paging that returns the first or next 100 results and the total; update `search-service.test.ts` and `search-service.property.test.ts`.
- **Backend route (`packages/backend/src/server/hall-routes.ts`).** Parse the new query parameters and return `results` (at most 100), `total`, and the next cursor; update its tests.
- **Backend server (`packages/backend/src/server/create-server.ts`).** Serve the built client with `@fastify/static` from a directory named in the Backend_Configuration, so the backend does not depend on the client package. Add the directory to `serverConfigSchema` in `packages/contract/src/schemas/backend-config.ts` as an optional `clientAssetsDir`.
- **Backend bench entry.** A new `packages/backend/bench/` entry starts the backend in-process with the Compute and fixture Extensions at `FIXTURE_SCALE_COUNTS` and serves the built client for the client benchmark (design choice 26).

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
  bounds: Rect; entrance: Pose; aisles: AisleSegment[];
  racks: Map<RackId, RackPlacement>; rows: Map<RowId, RowPlacement>; cableTrays: TraySegment[];
}
function placeHall(dataHall: DataHall, options: GeometryOptions): HallGeometry;
function clampToWalkable(geometry: HallGeometry, p: Vec2): Vec2;     // Req 2.3, 6.9 (nearest point)
function beaconSightLinesClear(geometry: HallGeometry): boolean;    // Req 3.3 (ray tests)
```

The dimensions and arrangement are design choice 11. `beaconSightLinesClear` casts rays from the four viewpoints of each Row (the centre of the front aisle and of the rear aisle, 0.5 m beyond each end Rack, at 1.6 m) to points across the light band of each Rack_Beacon in that Row, tests them against every Rack box, every other beacon mast, and every Cable_Tray, and returns true when at least one ray to each beacon's light band is unblocked from every viewpoint. It is the basis of Property 2.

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
interface AisleSegment { rect: Rect; row: RowId; face: PanelFace; }        // >= 1.2 m wide
interface Camera { pose: Pose; fovY: number; aspect: number; near: number; far: number; }
interface RenderSettings { effectiveDrawDistance: number; layersOn: ReadonlySet<string>; reducedDetail: boolean; }
function visibleComponents(state: DisplayedState, geom: HallGeometry, cam: Camera, settings: RenderSettings): ComponentKey[];
function visibleLinks(state: DisplayedState, geom: HallGeometry, cam: Camera, settings: RenderSettings): LinkKey[];
```

A kind whose `appearanceId` or `overviewAppearanceId` the registry does not provide falls back to the plain unit, plain marker, plain line, or labelled cell. `RenderSettings.effectiveDrawDistance` is the stored Component_Draw_Distance, shortened while Reduced_Detail_Mode is on (design choice 16).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system, essentially a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

These properties test the pure client core and the pure backend search functions this spec adds. WebGL drawing, colours, blinking, 3D appearance, screen-reader phrasing, animation, and the frame-rate and load-time bounds of Requirement 8 criteria 1 to 3 are covered by the example, integration, and benchmark tests in the Testing Strategy. Several criteria of this spec are already written as universally quantified statements (Requirement 5, criteria 15, 16, 33, 34; Requirement 10, criteria 20, 21, 22); the properties below carry them over.

### Property 1: Hall geometry is deterministic and valid

*For all* Data_Hall Layouts and geometry options, `placeHall` produces the same geometry on two runs; every Equipment placement maps to exactly one Rack at the placement's Rack_Slots; every Row has a front aisle segment and a rear aisle segment, each at least 1.2 metres wide and inside the Walkable_Area bounds; and every Rack position is distinct.

**Validates: Requirements 1.1, 1.9**

### Property 2: Every Rack_Beacon in a Row is visible from either end

*For all* Data_Hall Layouts and geometry options, from each of the four viewpoints of every Row (the centre of the front aisle and of the rear aisle, 0.5 m beyond each end Rack, at the eye height of 1.6 m), some part of the light band of each Rack_Beacon in that Row is reached by a sight line that no Rack box, no other Rack_Beacon, and no Cable_Tray blocks.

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

*For all* displayed states, geometries, and cursors, `nextIssue` yields the Equipment items whose Health_State is Critical or Degraded, each exactly once across a full cycle, in order of Severity_Order and then Row, Rack, and Rack_Slot position, returning the first such item after the cursor and wrapping to the first after the last, and omitting every Healthy or Unknown Equipment item; when the cursor item is no longer Critical or Degraded or has left the Data_Hall, `nextIssue` returns the first such item that the order places after the cursor's recorded position and Health_State, wrapping to the first when none follows; and the face selected for an Equipment item is the Rear_Panel exactly when a Component whose Panel_Face is rear determines that Equipment item's Health_State and the Front_Panel otherwise, independently of which View_Layers are on.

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

*For all* displayed states and starting focus, pressing Tab in the Hall_View moves focus to the next Equipment item in Row, Rack, and Rack_Slot order keeping the same panel face, and pressing Tab on a panel in Interactive_Mode visits that panel's Components, controls, and the Links of each drawn Component, with each such Link directly after its Component; and pressing the Focus_Switch_Key to the Overlay_Panels and back returns focus to the Hall_View target that last had focus when that target is still shown.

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
- **Layout change moves the camera out of the Walkable_Area.** The Navigation_Controller clamps the camera to the nearest interior point (Property 5; Requirement 6, criterion 9).

### Degraded rendering

When `fpsTrigger` reports ten consecutive 1-second windows under 20 frames per second (design choice 17), the client offers the Reduced_Detail_Mode once per Session (Requirement 8, criteria 4, 8); the User turns it on or off, and the choice is stored and applied everywhere (Requirement 8, criteria 5 to 7). WebGL 2 is required (Assumption 5); fallback-view adds the 2D view for browsers without it and the automatic offer of that view on a low frame rate.

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run` (never watch mode), Biome 2 with `noUndeclaredDependencies`, and `tsc` for types. `@rackwalk/client` joins the npm workspace; its tests live beside the code in `src/` (unit and property) and in `test/` (integration), and its shared fast-check arbitraries and fixtures live in `test/support/`. A `src/` file that is not a test imports neither `vitest`, `fast-check`, nor `happy-dom`; a pure-core `src/` file also imports neither `three` nor the DOM, so it compiles into the production bundle and passes `noUndeclaredDependencies`.

### Versions

Checked with `npm view` on 2026-11-27: `three` 0.187.0, `vite` 8.4.0, `preact` 11.2.0, `@preact/signals` 2.11.4 (peer `preact` >= 11), `@mapbox/tiny-sdf` 2.3.0, `happy-dom` 21.0.4, `axe-core` 4.14.1. The workspace pins `vitest` ^4.1.12 and `typescript` ^7.0.2 (root and backend `package.json`). `@vitest/browser-playwright` is pinned to 4.1.12 to match Vitest 4.1.12, which peers on that exact version; the latest 5.1.2 does not match. Vitest 4.1.12 accepts Vite 8. JSX uses `jsxImportSource: "preact"` in the client `tsconfig` rather than `@preact/preset-vite`, which would pull in `@babel/core`.

### Property-based tests

Each of the 25 correctness properties is one fast-check property test, at least 100 iterations, tagged `Feature: hall-view, Property {number}: {property text}`. They exercise the pure core and the deterministic reducer directly and never start WebGL or a socket. The two search properties (6, 7) are backend tests next to the search-service and route changes (design choice 24); the client cannot import `@rackwalk/backend`. Shared client arbitraries (in `test/support`):

- `arbDisplayedState` parameterised by a set of `ExtensionDeclarationPublic`, with Hosts, VMs, Hosting_Associations, Extension entities with and without Equipment, Components on both faces, Links across Rows, pair relationships, and group memberships, including Data_Halls without Hosts or VMs and Extensions with and without a View_Layer; built so references resolve, plus dangling variants for the reducer and resolution tests.
- `arbStateSequence` generates a sequence of backend states S0 to Sn and derives the `hall` parts P1 to Pn between them with a test-support diff in `packages/client/test/support` (the client cannot import the backend diff). This feeds the prefix-replay convergence property (17). The oracle for each prefix is `fromLayoutAndState(Sn)`. Because `applyHallPart` mutates the state it is given (design choice 25), each prefix starts from its own fresh `fromLayoutAndState(Sj)`, and a test that compares a state before and after a part clones the state before applying it.
- `arbCamera` and `arbGeometryOptions` for the geometry (1), beacon visibility (2), clamp (5), and draw-set properties (18, 19). `arbCamera` draws pitches within ±60°, with 0 often (bugfix `low-equipment-not-visible`). The draw-set oracle is a reference predicate over frustum containment of the pitched camera, the effective Component_Draw_Distance, and the rear-face test.
- `arbViewLayerSequence` for the settings round trip (20), and frame-timestamp and status arbitraries for the detector (24) and staleness (25) properties.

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

The benchmark plan also closes the remaining `rendering-spike.md` "Not Yet Measured" items: the Reference_Hardware walk, the walk with the fixture or generic Racks, a 1,000-change update during the walk, the other browsers (Edge, Firefox, Safari), a run with Links drawn as simple lines and anti-aliasing dropped (what the Reduced_Detail_Mode gains, and spike finding 5 about Link cost), and a run without culling (what the view cull gains). The spike folder is deleted once these are done, as its README states.

### Why not property-based everywhere

The 3D output, colours, blinking, animation, and screen-reader phrasing are visual or textual and have no universal input/output relation to assert; they are example-tested or verified by eye and by `axe-core`. Occlusion is the GPU depth test, measured and example-tested, not property-tested (Properties 18, 19). The frame-rate and load-time bounds are measured on real hardware. Transport, socket, and reconnection behaviour is integration-tested with fakes. The properties concentrate on the pure logic where generated input reveals edge cases.
