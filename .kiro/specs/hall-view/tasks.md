# Implementation Plan: hall-view

## Overview

This plan builds the Rackwalk_Client in a new workspace package, `@rackwalk/client` (`packages/client`), and makes the small additive contract and backend changes that the design lists under "Backend and contract changes this spec requires": server-side search ordering and keyset paging, the static serving of the built client, and a backend bench entry for the client benchmark. hall-model is already built in `@rackwalk/contract` and `@rackwalk/backend`, so no task recreates the workspace, the contract types, or the backend services.

The order follows the design's split between a pure client core and an impure shell. The contract and backend changes come first, then the client package, then the pure core, each part with its property tests: the displayed state and the State_Sync client reducer, the hall geometry, the navigation math and picking, selection and associations, the Health_Summary and notifications, the draw sets and appearances, the Rackwalk_Settings, staleness, the low-frame-rate detector, contrast, the Hall_Selector model, search routing, and the keyboard focus model. The shell follows: the transport and session flows, the Preact overlays and panels, the three.js Hall_Renderer, the Navigation_Controller and input, and the entry point that wires them together. The plan ends with the Benchmark_Walk harness and the measurements that `rendering-spike.md` and design choice 26 still owe.

Commands follow `rackwalk-tech.md` and always run once: `npm install`, `npm run build` (`tsc -b`), `npm run typecheck`, `npm test` (`vitest run`), and `npm run lint` (`biome check`). `npm run build` runs before `npm run typecheck` and `npm test`, because both use the build output of the workspace packages that a package imports. No task starts Vitest in watch mode, `tsc --watch`, `node --watch`, or the Vite dev server.

## Tasks

- [x] 1. Make the contract and backend changes that hall-view requires
  - [x] 1.1 Extend the search contract and the server configuration schema
    - `packages/contract/src/wire.ts`: add `SEARCH_HALL_PARAMETER` (the current Data_Hall), `SEARCH_CURSOR_PARAMETER` (the continuation cursor), and `SEARCH_PAGE_SIZE` = 100
    - Add the `SearchCursor` type of design choice 24: the full sort key of the last result on a page, that is the equals-the-term flag, the in-current-Data_Hall flag, the folded name, the folded `providerId`, and the record key; add `searchCursorSchema` (Zod) and the pure `encodeSearchCursor` and `decodeSearchCursor`, through which the cursor travels as JSON text in the query parameter
    - Give `SearchResponse` the `total` count of all matches and an optional `nextCursor`, present exactly when more matches follow the page; keep the compile-time JSON checks at the end of the file passing
    - `packages/contract/src/schemas/backend-config.ts`: add the optional `clientAssetsDir` to `serverConfigSchema`, the directory of the built client, so the backend does not depend on the client package
    - _Requirements: 2.6, 2.10, 2.11, 2.12_
  - [x] 1.2 Order and page the search in the Search_Service
    - `packages/backend/src/search/search-service.ts`: replace `search(term)` with `searchPage({ term, currentDataHall, after })`, which returns at most `SEARCH_PAGE_SIZE` results, the `total`, and the `nextCursor`
    - Order the matches as Requirement 2, criterion 10 states: each match whose folded name, folded identifier, or a folded search-field value equals the folded trimmed term first, then the matches in the current Data_Hall, then by folded name, then by folded `providerId`, then by record key in code-unit order, which makes the order total; reuse `foldForSearch` for the equals-the-term test
    - Keyset paging: return the matches whose sort key is strictly greater than the cursor's; select the page with one scan and a bounded selection of the 100 smallest sort keys rather than a sort of all matches, so a short term at the scale target stays within the 1 second of Requirement 2, criteria 6 and 11
    - Update the file header, which says that hall-view adds the order and the paging, and update `search-service.test.ts` and `search-service.property.test.ts` to the new method so they pass
    - _Requirements: 2.6, 2.10, 2.11_
  - [x] 1.3 Write property test for search matching and ordering
    - `packages/backend/src/search/search-service.ordering.property.test.ts`
    - **Property 6: Search matching and ordering (backend)**
    - **Validates: Requirements 2.6, 2.10**
  - [x] 1.4 Write property test for search keyset paging
    - `packages/backend/src/search/search-service.paging.property.test.ts`; generates index changes between two page requests by applying generated `hall` parts between the requests
    - **Property 7: Search keyset paging partitions the ordered matches (backend)**
    - **Validates: Requirements 2.6, 2.11, 2.12**
  - [x] 1.5 Accept the new parameters on the search route
    - `packages/backend/src/server/hall-routes.ts`: extend `searchQuerySchema` with the optional current Data_Hall (validated as the Layout and state route validates a Data_Hall identifier) and the optional cursor (decoded and validated with `searchCursorSchema`); an invalid cursor is a 400 with a fixed message that does not repeat the input
    - Return `results`, `total`, and `nextCursor` from `searchPage`; update `HallRoutesOptions` and the file header, and update `hall-routes.test.ts` and `hall-endpoints.requirements.test.ts` so they pass
    - _Requirements: 2.6, 2.11, 2.12_
  - [x] 1.6 Serve the built client from the Rackwalk_Backend
    - Add `@fastify/static` (a release for Fastify 5, checked with `npm view`) to the backend `dependencies` and run `npm install` once
    - `packages/backend/src/server/create-server.ts`: a `clientAssetsDir` option that registers `@fastify/static` at `/` after the State_Sync and hall data routes, so `/api` routes keep precedence; `index.html` is served with `cache-control: no-cache` and the hashed assets with a long immutable `cache-control`
    - `packages/backend/src/backend.ts`: pass `server.clientAssetsDir` from the Backend_Configuration, resolved against `baseDirectory` as `storage.sqlitePath` is; without it, no static route is registered
    - _Requirements: none directly; this serves the Rackwalk_Client, which talks only to the Rackwalk_Backend (Assumption 4)_
  - [x] 1.7 Write unit tests for the cursor codec and the static route
    - `packages/contract/src/wire.test.ts`: `decodeSearchCursor(encodeSearchCursor(c))` gives `c` back, and malformed text is rejected
    - `packages/backend/src/server/create-server.static.test.ts`: with a temporary directory holding an `index.html` and one asset, `/` serves the index with `no-cache`, the asset is served, `/api/data-halls` still reaches the hall data route, and without `clientAssetsDir` `/` is a 404
    - `hall-routes.test.ts` additions: the first page holds at most 100 results with the total, the next page follows the cursor, and an invalid cursor or Data_Hall identifier is a 400
    - _Requirements: 2.6, 2.11, 2.12_

- [x] 2. Set up the `@rackwalk/client` package
  - [x] 2.1 Create the package and add it to the workspace
    - `packages/client/package.json`: `"type": "module"`, `"private": true`; `dependencies` `"@rackwalk/contract": "*"`, `three` 0.187.0, `preact` 11.2.0, `@preact/signals` 2.11.4, and `@mapbox/tiny-sdf` 2.3.0; `devDependencies` `typescript`, `vite` 8.4.0, `@types/three` matching three 0.187, `vitest` ^4.1.12, `fast-check` ^4.11.0, `happy-dom` 21.0.4, `axe-core` 4.14.1, and `@vitest/browser-playwright` 4.1.12 (the exact version that Vitest 4.1.12 peers on; design, "Versions")
    - Scripts: `build` = `tsc -b && vite build` (the Vite step stays out of the root `build`, which the steering fixes as `tsc -b`; design, last paragraph of "Backend and contract changes"), `typecheck` = `tsc --noEmit -p tsconfig.typecheck.json`, `test` = `vitest run`, and `dev` = `vite`, which only a developer runs in a terminal
    - `packages/client/tsconfig.json`: extends the base with `composite`, `emitDeclarationOnly`, `outDir` `dist/types`, `module` `preserve`, `moduleResolution` `bundler`, `lib` `es2025`, `dom`, and `dom.iterable`, `jsx` `react-jsx` with `jsxImportSource` `preact` (no `@preact/preset-vite`, which pulls in `@babel/core`), `types` `vite/client`, `src` as the only input without `src/**/*.test.ts`, and a reference to `../contract`; `tsconfig.typecheck.json` with `composite` off and `noEmit` on over `src` and `test`
    - `packages/client/vite.config.ts`: build output to `dist/app` (so it never empties the `dist/types` of `tsc -b`), and a development proxy of `/api` and the State_Sync WebSocket (`STATE_SYNC_PATH`) to the backend address in an environment variable, default `http://127.0.0.1:` and the example port
    - `packages/client/index.html` with one canvas host and one overlay root, and an empty `src/main.ts`
    - Add `{ "path": "./packages/client" }` to the root `tsconfig.json` references
    - `biome.json`: add `**/vite.config.ts` to the `devDependencies` globs of `noUndeclaredDependencies`, because `vite.config.ts` imports the devDependency `vite`; `rackwalk-tech.md` lists the globs exactly, so confirm this with the user and add the same glob to the steering file's list in the same change
    - Run `npm install` once, which updates the committed `package-lock.json`
    - _Requirements: none directly; this is the package that every later client task fills_
  - [x] 2.2 Write the sanity test and run the commands
    - `packages/client/src/sanity.test.ts` imports `HALL_DATA_ROUTES` from `@rackwalk/contract`; the root `vitest.config.ts` picks the package up as a project, since it holds a `package.json`
    - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, and fix every failure
    - _Requirements: none directly_

- [x] 3. Implement the displayed state and the State_Sync client reducer
  - [x] 3.1 Define the `DisplayedState` and build it from a Layout and state
    - `packages/client/src/state/displayed-state.ts`: `DisplayedState` as the design's Data Models give it, with keyed maps for entities, Components, Links, and pair relationships (keyed by Association_Kind and both item keys), the `HallHealth`, Capability_Set, and Cloud_Connection_Status, and the indices `componentsByEntity`, `linksByComponent`, `pairsByItem` (both directions), `membersByGroup`, and `groupsByMember`, plus the placement of each Equipment item by entity key
    - Pure `fromLayoutAndState(response)` that builds a new state; `HallChangeSet` as the design gives it
    - The module imports neither `three` nor the DOM (design choice 3)
    - _Requirements: 6.1, 6.2, 6.13_
  - [x] 3.2 Implement `applyHallPart` and the Data_Hall list reducer
    - `packages/client/src/state/apply-hall-part.ts`: `applyHallPart(state, part)` applies the `changes` in the contract's fixed order and `associations.added` and `associations.removed`, mutates the state it is given, maintains every index incrementally, and returns the `HallChangeSet` naming each touched Rack, Equipment item, Component, Link, relationship, and membership (design choice 25)
    - Each change replaces a keyed record whole or removes it; a removal removes only the named record and its Health_State; a membership change replaces the member's `groupEntities` and updates both membership indices without computing co-member pairs; a reference that does not resolve yet is kept in the maps but reported as unresolved, so the draw set and the panels leave it out until its record arrives, and no step throws
    - `packages/client/src/state/data-hall-list.ts`: `DataHallListState`, `fromDataHallListResponse`, and `applyDataHallListPart` for added, removed, and changed summaries
    - _Requirements: 6.1, 6.2, 6.3, 6.10, 6.13_
  - [x] 3.3 Write the client arbitraries for declarations, hall states, and state sequences
    - `packages/client/test/support/arb/declarations.ts`: `arbPublicDeclarations`, sets of `ExtensionDeclarationPublic` with Equipment_Kinds, Rack_Kinds, Component_Kinds on both Panel_Faces that do and do not count toward their Equipment, Link_Kinds, pair and membership Association_Kinds, fields marked for display and search, appearance identifiers, and Extensions with and without a View_Layer; one of them is always the Compute_Extension's public part
    - `packages/client/test/support/arb/hall-state.ts`: `arbLayoutAndState` and `arbDisplayedState` parameterised by a declaration set, with Hosts, VMs, Hosting_Associations, Extension entities with and without Equipment, Components on both faces, Links across Rows, pair relationships, and group memberships, including Data_Halls without Hosts or VMs; built so references resolve, plus dangling variants
    - `packages/client/test/support/state-diff.ts`: a test-only diff from one `LayoutAndState` to another that emits a `hall` part in the contract's change order (the client cannot import the backend diff); `packages/client/test/support/arb/state-sequence.ts`: `arbStateSequence`, backend states S0 to Sn with the parts P1 to Pn between them
    - _Requirements: 6.1, 6.2, 6.13_
  - [x] 3.4 Write property test for reducer prefix-replay convergence
    - `packages/client/src/state/apply-hall-part.convergence.property.test.ts`; each prefix starts from its own fresh `fromLayoutAndState(Sj)`, and memberships and pair relationships are compared as sets
    - **Property 17: State_Sync client reducer prefix-replay convergence**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.13**
  - [x] 3.5 Write unit tests for the reducers
    - Applying the same part twice changes nothing the second time; the change set names exactly the touched records; a Component whose entity is absent is held out and appears once the entity arrives; a `data-hall-list` part adds, removes, and renames summaries
    - _Requirements: 6.1, 6.2, 6.10, 6.13_

- [x] 4. Implement the hall geometry
  - [x] 4.1 Implement `placeHall` and `clampToWalkable`
    - `packages/client/src/geometry/vec.ts`: the small vector, rectangle, and ray helpers that the pure modules share
    - `packages/client/src/geometry/place-hall.ts`: `HallGeometry`, `RackPlacement`, `RowPlacement`, `AisleSegment`, and `TraySegment` as the design gives them, and the pure `placeHall(dataHall, options)` with the dimensions and arrangement of design choice 11: Racks 0.6 by 1.2 by 2.0 m in `position` order along x, Rack_Slots of `2.0 / slotCount` m, Rows in columns with one cross aisle and alternating facing, shared and outer aisles 1.2 m wide, Rack_Beacon masts from 2.0 to 2.6 m with the light band from 2.45 m, Cable_Trays from 2.8 m along each Row and across the cross aisle, and Row signs at both ends
    - The Hall_Entrance of design choice 12: on the cross aisle at the near end, at 1.6 m, facing along the cross aisle
    - `clampToWalkable(geometry, p)` returns `p` when it lies in the Walkable_Area and otherwise the nearest point of the Walkable_Area
    - _Requirements: 1.1, 1.3, 1.8, 1.9, 2.3, 6.9, 10.11_
  - [x] 4.2 Implement the Rack_Beacon sight-line check
    - `packages/client/src/geometry/beacons.ts`: `beaconSightLinesClear(geometry)` casts rays from the four viewpoints of each Row (the centres of the front and rear aisles, 0.5 m beyond each end Rack, at 1.6 m) to points across the light band of each Rack_Beacon in that Row, and tests them against every Rack box, every other beacon mast, and every Cable_Tray
    - _Requirements: 3.3_
  - [x] 4.3 Implement Link routing through the Cable_Trays
    - `packages/client/src/geometry/link-route.ts`: `routeLink(geometry, state, link, linkKind)` returns the polyline from one Component's position up into the Cable_Tray above its Row, along the trays of the route that the Link_Kind declares, through the trays between Rows when the two Components lie in different Rows, and down to the other Component's position, computed from the Component positions whether or not the Components are drawn
    - _Requirements: 10.7, 10.8_
  - [x] 4.4 Write the geometry and camera arbitraries
    - `packages/client/test/support/arb/geometry.ts`: `arbDataHallLayout` (Rows with and without an Availability_Zone, Racks of several Rack_Kinds and slot counts up to the Racks_Per_Row limit), `arbGeometryOptions`, `arbCamera` (poses inside and outside the Walkable_Area, any heading), and a reference camera-view model over frustum containment and the rear-face test for the draw-set properties
    - _Requirements: 1.1, 1.9, 2.3, 3.3_
  - [x] 4.5 Write property test for hall geometry
    - `packages/client/src/geometry/place-hall.validity.property.test.ts`
    - **Property 1: Hall geometry is deterministic and valid**
    - **Validates: Requirements 1.1, 1.9**
  - [x] 4.6 Write property test for Rack_Beacon visibility
    - `packages/client/src/geometry/beacons.visibility.property.test.ts`
    - **Property 2: Every Rack_Beacon in a Row is visible from either end**
    - **Validates: Requirements 3.3**
  - [x] 4.7 Write property test for the walkable clamp
    - `packages/client/src/geometry/place-hall.clamp.property.test.ts`
    - **Property 5: Walkable clamp returns the nearest interior point**
    - **Validates: Requirements 2.3, 6.9**
  - [x] 4.8 Write unit tests for Link routing
    - A Link within one Row rises into that Row's tray and descends at the other Component; a Link between Rows passes through the trays between them; the route is the same when neither Component is drawn
    - _Requirements: 10.7, 10.8_

- [x] 5. Implement the navigation math and picking
  - [x] 5.1 Implement panel facing and the Next_Issue order
    - `packages/client/src/navigation/face-panel.ts`: `facePanel(geometry, equipment, face)` returns a camera pose that faces the Front_Panel or Rear_Panel from within Interaction_Distance (default 3 m) in the Walkable_Area; `whichFace(state, decls, equipment)` returns the Rear_Panel exactly when a Component whose Panel_Face is rear determines the Equipment item's Health_State, as the Introduction defines it, using each Component_Kind's `countsTowardEquipment`
    - `packages/client/src/navigation/next-issue.ts`: `nextIssue(state, geometry, cursor)` of design choice 20, with the cursor that records the position and the Health_State of its item, wrapping, and independent of the View_Layers
    - _Requirements: 2.7, 2.8, 4.17, 4.22, 5.9, 9.12_
  - [x] 5.2 Write property test for Next_Issue
    - `packages/client/src/navigation/next-issue.property.test.ts`
    - **Property 8: Next_Issue ordering, facing, and wrap**
    - **Validates: Requirements 2.8, 4.22**
  - [x] 5.3 Implement picking
    - `packages/client/src/navigation/pick.ts`: `pickRay(geometry, state, ray, cameraPos, drawn)` of design choice 21: Rack boxes first, then the slot rectangles of the facing face for Equipment, then the Component rectangles of that face among the drawn Components, and Links by screen-space distance to each drawn Link's projected route; the hit reports whether the camera is within Interaction_Distance of the hit face, which decides whether a panel may enter Interactive_Mode
    - _Requirements: 4.1, 5.1, 5.18, 5.19_
  - [x] 5.4 Write unit tests for picking and panel facing
    - A ray at a slot picks its Equipment item on the facing face; a Component that is not drawn is not picked; a Link is picked within its screen-space tolerance; a hit beyond Interaction_Distance does not allow Interactive_Mode; `facePanel` poses lie in the Walkable_Area within Interaction_Distance
    - _Requirements: 4.1, 4.17, 5.18, 5.19_

- [x] 6. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement selection and associations
  - [x] 7.1 Implement `resolveAssociations`
    - `packages/client/src/selection/associations.ts`: `Selection` and `AssociationResult` as the design gives them, and the pure `resolveAssociations(state, selection, layersOn, decls)`: the Hosting_Association both ways (criteria 2, 3), pair Association_Kind relationships (20), Links from a selected Equipment item, Component, or Link (21 to 23), membership Associated_Items as the other members of the selected item's group entities read from the indices (20), and the members of a Selected_Group_Entity in the current Data_Hall (27, 34)
    - A kind of an Extension that declares a View_Layer counts only while that View_Layer is on; a kind of an Extension without a View_Layer, the Hosting_Association among them, always counts (design choice 28); a relationship with an unresolved end is left out
    - _Requirements: 5.2, 5.3, 5.6, 5.15, 5.16, 5.20, 5.21, 5.22, 5.23, 5.27, 5.33, 5.34, 10.18_
  - [x] 7.2 Implement the selection transitions
    - `packages/client/src/selection/selection.ts`: pure transitions that return the new `Selection` and the View_Layers to turn on: select an Equipment item, Component, or Link in place of any previous selection (5.1, 5.18, 5.19); select a Group_Entity and turn on the View_Layer of each Extension that declares an Association_Kind through which Hall_Items belong to it (5.25, 5.26); clear (5.13); reconcile after a change set, clearing a selection whose subject was removed (5.14) or whose Data_Hall was closed (6.11); and reconcile after a View_Layer turns off (5.31, 5.32)
    - _Requirements: 5.1, 5.13, 5.14, 5.18, 5.19, 5.25, 5.26, 5.31, 5.32, 6.11_
  - [x] 7.3 Implement the Association_Panel model
    - `packages/client/src/selection/association-panel.ts`: from the `AssociationResult` and the state, the groups by Association_Kind or Link_Kind with the values of each entry: for a VM under a Host, the name, Power_State, VM_Server Health_State, Row, Rack, and Rack_Slot (5.7); for the Host of a VM, the same values of the Host (5.8); the statements "runs no VMs" (5.10) and "no Host is reported" (5.11); for Equipment, Components, and Links the values of criterion 24; and for a Selected_Group_Entity its identifier, name, kind, Health_State with reason, declared fields, and member groups (5.28); each entry carries its Go_To target
    - _Requirements: 5.7, 5.8, 5.10, 5.11, 5.24, 5.28_
  - [x] 7.4 Write property test for association resolution
    - `packages/client/src/selection/associations.model.property.test.ts`; the oracle reads the Hosting_Associations, pair relationships, Links, and `groupEntities` of the generated `LayoutAndState` directly, and uses the contract's `membersOfGroupEntity` for group members; the generated sequences include `hall` parts that change memberships (6.13)
    - **Property 14: Association resolution matches the relationship model**
    - **Validates: Requirements 5.2, 5.3, 5.15, 5.20, 5.21, 5.22, 5.23, 5.27, 5.34, 6.13**
  - [x] 7.5 Write property test for highlight symmetry
    - `packages/client/src/selection/associations.symmetry.property.test.ts`
    - **Property 15: Association and Link highlight symmetry**
    - **Validates: Requirements 5.16, 5.33**
  - [x] 7.6 Write property test for selection clearing
    - `packages/client/src/selection/selection.clear.property.test.ts`
    - **Property 16: Selection clears when its subject leaves or its layer turns off**
    - **Validates: Requirements 5.13, 5.14, 5.31, 5.32**
  - [x] 7.7 Write unit tests for the Association_Panel model
    - A Host with VMs, a Host without VMs, a VM without a Host, a selected Link with both Components, and a Selected_Group_Entity with members under their Association_Kinds
    - _Requirements: 5.7, 5.8, 5.10, 5.11, 5.24, 5.28_

- [x] 8. Implement the Health_Summary, the Critical notifications, and the displayed health
  - [x] 8.1 Implement the Health_Summary counts and highlight
    - `packages/client/src/health/summary.ts`: `healthSummary(state, decls, layersOn)` counts the Equipment of each Equipment_Kind in each Health_State whatever View_Layers are on, and the Links of each Link_Kind of an on View_Layer; `summaryHighlight(state, geometry, pick)` returns the highlighted Equipment or Links and the Overview_Map Racks that hold such Equipment or the Equipment of a Component that such a Link connects
    - `toggleSummaryPick(current, pick)` and the clearing rules: picking the same count again, the Clear_Selection_Control, and turning off the View_Layer of the count's Link_Kind leave no highlight
    - _Requirements: 3.7, 3.8, 3.14, 3.15, 3.16, 3.22, 4.21_
  - [x] 8.2 Implement the Critical notification grouping
    - `packages/client/src/health/notifications.ts`: `criticalNotifications(update, list)` reads only the `critical-equipment` parts of one update, emits one notification per part naming the Equipment_Kind, the entity, the Data_Hall (Region and Cloud_Connection name from the list), the Rack, and the reason when there are at most 10, and one grouped notification with the count and the affected Data_Halls when there are more
    - _Requirements: 3.12, 3.13_
  - [x] 8.3 Implement the displayed health and the recorded reasons
    - `packages/client/src/health/displayed-health.ts`: the Health_State shown for each Equipment item (Status_LEDs on both faces), each Rack (Rack_Beacon and Overview_Map), and each Component and Link, read from the backend's `HallHealth`, which already includes the counted Components, with no input from the View_Layers or the Component_Draw_Distance
    - `packages/client/src/health/reasons.ts`: the reason text of a Degraded, Critical, or Unknown Health_State, naming the entity or Component that the Health_Aggregator recorded as determining it together with that item's own recorded reason
    - _Requirements: 3.1, 3.2, 3.9, 3.18, 4.19, 4.21, 10.5_
  - [x] 8.4 Write property test for the Health_Summary counts
    - `packages/client/src/health/summary.counts.property.test.ts`
    - **Property 10: Health_Summary counts**
    - **Validates: Requirements 3.7, 3.16**
  - [x] 8.5 Write property test for the Health_Summary highlight
    - `packages/client/src/health/summary.highlight.property.test.ts`
    - **Property 11: Health_Summary highlight**
    - **Validates: Requirements 3.8, 3.14, 3.15, 3.22**
  - [x] 8.6 Write property test for the Critical notification grouping
    - `packages/client/src/health/notifications.property.test.ts`
    - **Property 12: Critical notification grouping**
    - **Validates: Requirements 3.12, 3.13**
  - [x] 8.7 Write unit tests for the recorded reasons
    - An Equipment item determined by its entity, one determined by a rear Component, and an Unknown Equipment item each show the determining item's name and reason
    - _Requirements: 4.19_

- [x] 9. Implement the draw sets and the appearance resolution
  - [x] 9.1 Implement the draw-set predicates
    - `packages/client/src/render-model/draw-set.ts`: `RenderSettings` and `Camera` as the design gives them; `effectiveDrawDistance(settings)`, the stored Component_Draw_Distance or, while the Reduced_Detail_Mode is active, the smaller of it and 4 m (design choice 16)
    - `visibleComponents(state, geometry, camera, settings)`: the Components of an on View_Layer on Front_Panels and Rear_Panels that are not in Interactive_Mode, culled per Rack against the frustum and the rear-face orientation (conservative, design choice 5), with the exact per-Component distance and View_Layer tests
    - `visibleLinks(state, geometry, camera, settings)`: the Links of an on View_Layer in the current Data_Hall whose route the camera's view can show, with no distance test
    - `drawnEquipment(state, geometry, camera)`: every Equipment item the view can show, whatever View_Layers are on; `faceIndicators(...)`: for each drawn face, whether its Status_LED and, for a VM_Server, its VM_Marker are drawn, decided by one shared predicate so the marker is drawn exactly when the LED is
    - _Requirements: 1.6, 4.18, 10.1, 10.5, 10.6, 10.16, 10.17, 10.19, 10.20, 10.21_
  - [x] 9.2 Implement the appearance registry and the Compute client part
    - `packages/client/src/render-model/appearances.ts`: `AppearanceRegistry` (equipment, component, link, overview) and the pure `resolveAppearance(kind, registry)`, which yields the kind's appearance when the registry provides its identifier and otherwise the plain fallback: a plain unit labelled with the Equipment_Kind name on front and rear, a plain marker labelled with the Component_Kind name, a plain line labelled with the Link_Kind name in the tooltip, or an Overview_Map cell labelled with the Rack_Kind name
    - `packages/client/src/extensions/compute/appearances.ts`: the Compute client part (design choices 9 and 14) as data that the renderer and the Overview_Map read: `compute-host-server`, `compute-vm-server` with the VM_Marker (a bold diagonal hatch band and the letters "VM" on front and rear), and `compute-host-rack` and `compute-vm-rack` Overview_Map cells with solid and double outlines; it registers through the same interface that later Extension packages use
    - _Requirements: 1.4, 1.5, 1.10, 1.11, 3.10, 3.19, 10.2, 10.3, 10.9, 10.10_
  - [x] 9.3 Write property test for the drawn Components
    - `packages/client/src/render-model/draw-set.components.property.test.ts`; oracle: the reference camera-view model of task 4.4
    - **Property 18: Drawn Components are the visible in-distance on-layer Components**
    - **Validates: Requirements 10.1, 10.16, 10.20**
  - [x] 9.4 Write property test for the drawn Links
    - `packages/client/src/render-model/draw-set.links.property.test.ts`
    - **Property 19: Drawn Links are the visible on-layer Links**
    - **Validates: Requirements 10.6, 10.17, 10.21**
  - [x] 9.5 Write property test for the displayed Equipment and Rack health
    - `packages/client/src/render-model/draw-set.health.property.test.ts`; uses the displayed health of task 8.3 and `drawnEquipment`
    - **Property 13: Displayed Equipment and Rack health ignore View_Layers and draw distance**
    - **Validates: Requirements 4.21, 10.5, 10.19**
  - [x] 9.6 Write property test for the VM_Marker
    - `packages/client/src/render-model/draw-set.vm-marker.property.test.ts`
    - **Property 22: VM_Marker is drawn exactly when the Status_LED is**
    - **Validates: Requirements 1.6, 4.18**
  - [x] 9.7 Write property test for the appearance fallback
    - `packages/client/src/render-model/appearances.property.test.ts`
    - **Property 3: Appearance-or-plain fallback**
    - **Validates: Requirements 1.10, 1.11, 3.10, 3.19, 10.2, 10.3, 10.10**

- [x] 10. Implement the Rackwalk_Settings, staleness, the low-frame-rate detector, and contrast
  - [x] 10.1 Implement the Rackwalk_Settings
    - `packages/client/src/settings/settings.ts`: `RackwalkSettings` and `Settings` as the design gives them, the defaults and ranges of design choice 27 (walking speed 0.5 to 5 m/s, default 1.5; Component_Draw_Distance 2 to 40 m, default 10; Focus_Switch_Key F6), and a `LocalStorageSettings` over an injected `Storage` under one versioned key, which drops out-of-range or malformed stored values to their defaults; access-and-audit later replaces it with a backend store (design choice 8)
    - `applyStoredViewLayers(decls, settings)`: on each receipt of the Data_Hall list, each View_Layer of an Extension that declares one is on or off as stored, keyed by Extension name, and on when nothing is stored (design choice 28); `setViewLayer` and `setReducedDetailMode` store the choice
    - _Requirements: 2.1, 8.5, 8.6, 9.5, 10.13, 10.14, 10.15, 10.22_
  - [x] 10.2 Write property test for the View_Layer round trip
    - `packages/client/src/settings/settings.view-layers.property.test.ts`; a new Session is a new `LocalStorageSettings` over the same storage
    - **Property 20: View_Layer on/off state round-trips across receiving the Data_Hall list**
    - **Validates: Requirements 8.6, 10.14, 10.15, 10.22**
  - [x] 10.3 Implement staleness, the server clock offset, and the banner model
    - `packages/client/src/status/staleness.ts`: `isStale(status, serverNow)` of design choice 19 and `clockOffset(dateHeader, receivedAt)`, which keeps the most recent offset from the HTTP `Date` header
    - `packages/client/src/status/banners.ts`: from the Cloud_Connection_Statuses and the estimated server time, the Cloud_Connections with a Stale_Indicator (with the time of the last successful refresh, or "awaiting first refresh") and those with an Unavailable_Banner naming the Cloud_Connection
    - _Requirements: 6.4, 6.8, 7.1, 7.2, 7.3_
  - [x] 10.4 Write property test for staleness
    - `packages/client/src/status/staleness.property.test.ts`
    - **Property 25: Staleness is a pure function of the status and the current server time**
    - **Validates: Requirements 6.4, 6.8**
  - [x] 10.5 Implement the low-frame-rate detector and the once-per-Session offer
    - `packages/client/src/perf/fps-trigger.ts`: `fpsTrigger(frameTimestamps, hiddenIntervals)` of design choice 17, over consecutive 1-second windows of visible time; `ReducedDetailOffer` over an injected `sessionStorage` flag, so the offer is made at most once per browser tab lifetime until access-and-audit brings the real Session
    - _Requirements: 8.4, 8.8_
  - [x] 10.6 Write property test for the low-frame-rate detector
    - `packages/client/src/perf/fps-trigger.property.test.ts`
    - **Property 24: Low-frame-rate detector**
    - **Validates: Requirements 8.4, 8.8**
  - [x] 10.7 Implement the overlay palette and the contrast check
    - `packages/client/src/overlays/palette.ts`: every overlay text style as a text colour on an opaque panel or tooltip background, and the Health_State colours of Requirement 3, criterion 1; `packages/client/src/a11y/contrast.ts`: the WCAG `contrastRatio(fg, bg)`
    - _Requirements: 9.6_
  - [x] 10.8 Write property test for overlay contrast
    - `packages/client/src/a11y/contrast.property.test.ts`; generates over every style of the palette and checks the ratio against 4.5:1
    - **Property 23: Overlay text contrast**
    - **Validates: Requirements 9.6**

- [x] 11. Implement the Hall_Selector model, search routing, and the keyboard focus model
  - [x] 11.1 Implement the Hall_Selector model
    - `packages/client/src/hall-selector/model.ts`: `groupDataHalls(list)` groups every Data_Hall of the list under its Cloud_Connection, by Cloud_Connection identifier, with the Cloud_Connection name and each Data_Hall's Region name and Health_State
    - _Requirements: 1.7, 6.10_
  - [x] 11.2 Write property test for the Hall_Selector model
    - `packages/client/src/hall-selector/model.property.test.ts`
    - **Property 4: Hall_Selector lists every Data_Hall, grouped by Cloud_Connection**
    - **Validates: Requirements 1.7**
  - [x] 11.3 Implement search result routing and the search panel model
    - `packages/client/src/search/route-result.ts`: `routeSearchResult(record, decls)` of design choice 23: navigate to the Equipment (Front_Panel) or, for a rear Component, the Rear_Panel; select a Group_Entity whose kind is the `membershipGroupEntityKind` of a membership Association_Kind; otherwise show the entity's details in an Overlay_Panel without moving the camera; each route names the Data_Hall to open when it is not the current one
    - `packages/client/src/search/search-panel.ts`: the term, the results shown so far, the total, and the next cursor, with each result labelled with its kind and, for a Component, its entity's name; the more-results control is offered while fewer results are shown than the total
    - _Requirements: 2.6, 2.7, 2.9, 2.11, 2.12, 5.25, 5.29_
  - [x] 11.4 Write property test for search result routing
    - `packages/client/src/search/route-result.property.test.ts`
    - **Property 9: Search result routing by category**
    - **Validates: Requirements 2.7, 2.9, 5.25**
  - [x] 11.5 Implement the keyboard focus model and the key map
    - `packages/client/src/a11y/focus-order.ts`: `nextEquipmentFocus(state, current)` in Row, Rack, and Rack_Slot order keeping the panel face, ending at the last Equipment item so Tab leaves the canvas (no keyboard trap); `panelTabOrder(panel, drawnLinks)` with each drawn Link directly after its Component; and the `FocusModel` that the Focus_Switch_Key toggles between the Hall_View and the Overlay_Panels, restoring the last Hall_View target when it is still shown (design choice 10)
    - `packages/client/src/input/key-map.ts`: the key map of design choice 13, with movement matched by `KeyboardEvent.code` and every other command matched by `KeyboardEvent.key`, letters case-insensitively, the face-the-other-panel key as `,`, and the configured Focus_Switch_Key; the list that the Keyboard_Help shows comes from the same table
    - _Requirements: 9.1, 9.2, 9.7, 9.8, 9.9, 9.10, 9.12, 9.13, 9.14_
  - [x] 11.6 Write property test for the keyboard focus order
    - `packages/client/src/a11y/focus-order.property.test.ts`
    - **Property 21: Keyboard focus order and the Focus_Switch_Key restore**
    - **Validates: Requirements 9.2, 9.7, 9.8, 9.14**
  - [x] 11.7 Write unit tests for the key map and the search panel model
    - An AZERTY layout's `KeyW` code (the key labelled Z) moves forward while `KeyZ` (labelled W) does not, and `n` and `N` both give Next_Issue; a changed Focus_Switch_Key is honoured; a second page appends to the results and the control disappears at the total
    - _Requirements: 2.1, 2.12, 9.7, 9.9_

- [x] 12. Checkpoint - Ensure all tests pass
  - The pure client core is complete. Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 13. Implement the transport and the session flows
  - [x] 13.1 Implement the BackendClient and the backoff
    - `packages/client/src/transport/backend-client.ts`: the design's `BackendClient` over an injected `fetch` and `WebSocket` constructor: the Data_Hall list and the Layout and state (`layoutAndStatePath`), each returning the HTTP `Date` header for the clock offset; `search` with the term, the current Data_Hall, and the encoded cursor; and the socket, which sends each `OpenDataHallsMessage` with the whole open set, tells acks from updates with `isOpenDataHallsAck`, and drops and logs a malformed message while keeping the socket open
    - `packages/client/src/transport/backoff.ts`: the pure `nextBackoff(attempt, random)` with base 500 ms, factor 2, cap 30,000 ms, and full jitter within the cap
    - _Requirements: 2.6, 2.11, 6.6, 6.12_
  - [x] 13.2 Implement the session controller
    - `packages/client/src/transport/hall-session.ts`: the startup flow (open the socket, empty open set, wait for its ack, fetch and patch the Data_Hall list with the buffered `data-hall-list` parts), the open flow (send the open set, wait for its ack through the FIFO of pending opens, fetch the Layout and state, build the `DisplayedState`, replay the buffered `hall` parts), and the discard of a fetched Layout and state whose Data_Hall is no longer current
    - On a lost socket: report disconnected for the Disconnected_Banner, reconnect with `nextBackoff`, repeat the handshake, reload the Data_Hall list and then, when the current Data_Hall is still listed, its Layout and state, replay, and only then report connected; skip the reload and close the Data_Hall when the list no longer holds it, and treat a 404 for the Layout and state the same way; reset the attempt counter on the successful open
    - Retry a failed HTTP fetch on the same backoff while keeping the last displayed state; report when the User opens or leaves a Data_Hall
    - _Requirements: 6.5, 6.6, 6.7, 6.10, 6.11, 6.12, 7.1_
  - [x] 13.3 Write unit tests for the transport and the session flows
    - With a fake socket and a fake `fetch`: the empty first open, an update between the ack and the response replayed onto the response, FIFO ack matching under rapid switching with the stale fetch discarded, the backoff schedule never above 30 s, the banner cleared only after both reloads, the removed current Data_Hall closed without a Layout reload, a 404 treated as removal, and a malformed message dropped
    - _Requirements: 6.5, 6.6, 6.7, 6.11, 6.12_

- [x] 14. Implement the application store, the panels, and the overlays
  - [x] 14.1 Implement the application store and its controller
    - `packages/client/src/app/store.ts`: the design's `UiState` as `@preact/signals`, the `DataHallListState` and the `DisplayedState` of the current Data_Hall, and the actions that tie the core together: apply each update through the reducers and expose the `HallChangeSet` to the renderer; reconcile the selection, the Health_Summary highlight, and the Interactive_Mode panel after each change set and View_Layer change; add the Critical notifications of each update; re-evaluate the banners on each status and on a one-second timer; turn View_Layers on and off through the Settings; record the Next_Issue cursor; and the removed-Data_Hall message of design choice 18
    - _Requirements: 3.12, 3.13, 3.14, 3.15, 3.22, 5.12, 5.13, 5.14, 5.26, 5.31, 5.32, 6.1, 6.4, 6.8, 6.11, 6.13, 7.1, 7.2, 7.3, 10.13, 10.14_
  - [x] 14.2 Implement the panel and tooltip content models
    - `packages/client/src/panels/panel-content.ts`: pure content of the Front_Panel and the Rear_Panel in Interactive_Mode and of View_Details for a VM_Server (4.2, 4.4), a Host_Server (4.3, 4.5, 4.6 where utilization is reported, 4.9 and 4.10 where the Capability_Set includes Host maintenance), and Extension Equipment (4.11, 4.12); the front Components (4.13) and the rear Components with the Status_LED and entity name (4.14); a selected Component's details with its Group_Entities (4.15, 5.30); the Component list and the Rear_Panel control in the details (4.16); the Power_Indicator symbol of each Power_State (3.6); the recorded reasons through task 8.3 (4.19); and the Components shown whatever View_Layers are on (4.20)
    - `packages/client/src/panels/tooltip-content.ts`: the tooltips of an Equipment item (3.11), a Component (3.20), and a Link (3.21), with the fields marked for display
    - _Requirements: 3.6, 3.11, 3.20, 3.21, 4.2, 4.3, 4.4, 4.5, 4.6, 4.9, 4.10, 4.11, 4.12, 4.13, 4.14, 4.15, 4.16, 4.19, 4.20, 5.30_
  - [x] 14.3 Implement the Interactive_Mode panel and the tooltip
    - `packages/client/src/panels/InteractivePanel.tsx`: the docked panel with a leader line to the projected Equipment face (design choice 22), part of the Hall_View focus region, rendering the content of task 14.2, live as the store updates (4.8), with selectable Components (5.18) and the control that moves to the Rear_Panel (4.17); `packages/client/src/overlays/Tooltip.tsx` on point or focus
    - _Requirements: 3.11, 3.20, 3.21, 4.1, 4.8, 4.15, 4.17, 5.18, 9.6_
  - [x] 14.4 Implement the Hall_Selector, search, and control overlays
    - `packages/client/src/overlays/`: `HallSelector.tsx` (1.7, 6.10); `SearchPanel.tsx` with the count of all matches and the more-results control (2.6, 2.11, 2.12); `EntityDetailsPanel.tsx` for an Extension entity without Equipment (2.9); `ViewLayerControl.tsx`, one row per Extension that declares a View_Layer, keyboard-operable (10.12, 10.13, 9.11); `KeyboardHelp.tsx` from the key map (9.9); `Banners.tsx` for the Stale_Indicator, the Unavailable_Banner, and the Disconnected_Banner (6.4, 6.5, 6.8, 7.1 to 7.3); the Reduced_Detail_Mode offer and its active indicator (8.4, 8.5, 8.7); the removed-Data_Hall message (6.11); and the panel with the Next_Issue_Control and the Clear_Selection_Control (2.8, 3.15, 5.13)
    - _Requirements: 1.7, 2.6, 2.8, 2.9, 2.11, 2.12, 3.15, 5.13, 6.4, 6.5, 6.8, 6.10, 6.11, 7.1, 7.2, 7.3, 8.4, 8.5, 8.7, 9.9, 9.11, 10.12, 10.13_
  - [x] 14.5 Implement the Health_Summary, Overview_Map, Association_Panel, and Notification_Center overlays
    - `HealthSummary.tsx`: the counts of task 8.1 with selectable counts (3.7, 3.8, 3.14, 3.16)
    - `OverviewMap.tsx` (SVG): every Rack coloured by its Health_State (3.9), Rack_Kinds by appearance outline or a label of the Rack_Kind name (3.10, 3.19), the Health_Summary highlight (3.8) and the association marks (5.4) in outlines distinct from each other, from the Rack_Kind outlines, and from the colours (5.17), the camera position and heading (2.4), and selecting a point in the Walkable_Area to move there (2.5)
    - `AssociationPanel.tsx`: the model of task 7.3 with Go_To_Controls (5.7 to 5.11, 5.24, 5.28); `NotificationCenter.tsx`: the notifications of task 8.2 (3.12, 3.13)
    - _Requirements: 2.4, 2.5, 3.7, 3.8, 3.9, 3.10, 3.12, 3.13, 3.14, 3.16, 3.19, 5.4, 5.7, 5.8, 5.9, 5.10, 5.11, 5.17, 5.24, 5.28_
  - [x] 14.6 Implement the screen reader announcements
    - `packages/client/src/a11y/announcements.ts`: pure texts for focus on a Front_Panel or Rear_Panel (kind, name, Health_State, face, and Power_State for a VM_Server), for a new selection (each Association_Kind or Link_Kind with its count), and for focus on a Component or a Link; `packages/client/src/a11y/LiveRegion.tsx`, a polite WAI-ARIA live region that announces without moving focus
    - _Requirements: 9.3, 9.4, 9.15, 9.16_
  - [x] 14.7 Write unit tests for the panel and tooltip content
    - A VM with and without a Host, a Host with and without Host maintenance and utilization, an Extension Equipment item with front and rear Components, a Component's details with its Group_Entities, and the tooltips of each kind
    - _Requirements: 3.6, 3.11, 3.20, 3.21, 4.2, 4.3, 4.4, 4.5, 4.6, 4.9, 4.10, 4.11, 4.12, 4.13, 4.14, 4.15, 4.16, 5.30_
  - [x] 14.8 Write DOM tests for the overlays
    - Under happy-dom (`// @vitest-environment happy-dom`), as `*.test.ts` files that render with Preact's `h` (the root Vitest include and the Biome globs name `*.test.ts` only): the Hall_Selector grouping, the search count and more control, the View_Layer_Control rows and keyboard toggling, the Keyboard_Help listing, the banners on status changes, the removed-Data_Hall message, the Reduced_Detail_Mode offer and indicator, and the Association_Panel Go_To_Controls; run `axe-core` against each rendered overlay
    - _Requirements: 1.7, 2.12, 6.4, 6.5, 6.8, 6.11, 7.2, 7.3, 8.4, 8.7, 9.9, 9.11, 10.12_
  - [x] 14.9 Write unit tests for the announcements
    - The texts of Requirement 9, criteria 3, 4, 15, and 16, and that the live region keeps focus where it is
    - _Requirements: 9.3, 9.4, 9.15, 9.16_
  - [x] 14.10 Write the browser-mode accessibility suite
    - `packages/client/vitest.browser.config.ts` with the Playwright provider of `@vitest/browser-playwright` and the client script `test:browser` = `vitest run --config vitest.browser.config.ts`; tests under `packages/client/test/browser/` named `*.browser.ts`, so `npm test` never runs them
    - Check in a real tab ring that Tab and the Focus_Switch_Key leave every Overlay_Panel and the Interactive_Mode panel (no keyboard trap) and that focused controls are visible
    - _Requirements: 9.7, 9.8, 9.10_

- [x] 15. Implement the Hall_Renderer
  - [x] 15.1 Set up the renderer, the frame loop, and the glyph atlas
    - `packages/client/src/renderer/hall-renderer.ts`: own the canvas, require a WebGL 2 context (Assumption 5), create a three.js `WebGLRenderer` and a 60-degree perspective camera, render through a multisampled render target that the Reduced_Detail_Mode swaps for a non-multisampled one (design choice 16), run the frame loop on `requestAnimationFrame`, pause the clock while the tab is hidden, and feed frame timestamps to `fpsTrigger`
    - `packages/client/src/renderer/glyph-atlas.ts`: one signed-distance-field glyph atlas built once at load with `@mapbox/tiny-sdf`, and instanced text quads at a given world height
    - _Requirements: 1.1, 8.1, 8.4_
  - [x] 15.2 Draw the static hall
    - `packages/client/src/renderer/static-hall.ts`: the floor and aisles, the Racks as instanced opaque boxes with labels of the Rack identifier and Rack_Kind on front and rear, the Row signs at both ends with the Availability_Zone or the no-Availability_Zone statement, the Rack_Beacons with their Health_State colour and icon shape, and the Cable_Trays above every Row and between the Rows whatever View_Layers are on, all from `placeHall`
    - _Requirements: 1.1, 1.2, 1.3, 1.9, 3.2, 3.3, 3.4, 3.5, 10.11_
  - [x] 15.3 Draw the Equipment
    - `packages/client/src/render-model/equipment-instances.ts`: pure instance data (transforms, colours, icon indices) for the Equipment of each Equipment_Kind from the state, the geometry, and the resolved appearances
    - `packages/client/src/renderer/equipment-layer.ts` and `packages/client/src/extensions/compute/three-appearances.ts`: instanced Equipment in its appearance or as a plain unit labelled on both faces, a Status_LED with its icon shape on both faces, the VM_Marker on both faces of every VM_Server by the predicate of task 9.1, and the Power_Indicator symbol on each VM_Server's front; blink Critical LEDs and beacons once per second, or show static icons while reduced motion is requested; `rebuild(keys)` for the Equipment of a change set
    - _Requirements: 1.1, 1.4, 1.5, 1.6, 1.10, 1.11, 3.1, 3.4, 3.5, 3.6, 4.18, 9.5, 10.5_
  - [x] 15.4 Draw the Components and Links
    - `packages/client/src/render-model/component-instances.ts` and `link-instances.ts`: pure instance and route data
    - `packages/client/src/renderer/component-layer.ts`: the Components of `visibleComponents` in their appearance or as a plain labelled marker, on the face their Panel_Face names, with their Health_State colour and icon and a 9 mm label of their display fields (design choice 15), and the per-instance distance test in the vertex shader against the effective Component_Draw_Distance
    - `packages/client/src/renderer/link-layer.ts`: the Links of `visibleLinks` along `routeLink`, as ribbons in their appearance (6 mm, never thinner than 1.5 px) or as plain lines, with a distinct pattern per Health_State, and as single-pixel lines while the Reduced_Detail_Mode is active; each layer has `rebuild(keys)`
    - _Requirements: 3.17, 3.18, 10.1, 10.2, 10.3, 10.4, 10.6, 10.7, 10.8, 10.9, 10.10, 10.16, 10.17_
  - [x] 15.5 Draw the selection, association, and Health_Summary highlights
    - `packages/client/src/renderer/highlight-layer.ts`: the Selected_Item highlight, the Association_Highlight of each Association_Kind and Link_Kind as a distinct outline or pattern that differs from the other kinds, the selection highlight, the Health_Summary highlight, and the Health_State colours, icons, and patterns, applied from `resolveAssociations` within 500 ms of a selection; the highlights of an off View_Layer's kinds are omitted
    - _Requirements: 3.8, 5.1, 5.2, 5.3, 5.5, 5.6, 5.18, 5.19, 5.20, 5.21, 5.22, 5.23, 5.27, 10.18_
  - [x] 15.6 Apply change sets incrementally
    - In `hall-renderer.ts`: on each `HallChangeSet` from the store, re-place only the changed Rows and Racks, call each layer's `rebuild` with the named keys, and refresh the highlights, so an update of up to 1,000 changed Hall_Items is shown within one second without reloading the Data_Hall or moving the camera (the camera clamp of Requirement 6, criterion 9 aside)
    - _Requirements: 6.1, 6.2, 6.3, 8.3_
  - [x] 15.7 Write unit tests for the instance-data builders
    - The Equipment, Component, and Link instance data hold one instance per drawn item with its Health_State colour and icon, the VM_Marker instances match the VM_Servers, and a rebuild for a change set touches only the named instances
    - _Requirements: 1.4, 3.1, 3.18, 6.1, 6.2_

- [x] 16. Implement the Navigation_Controller and input
  - [x] 16.1 Implement the Navigation_Controller
    - `packages/client/src/navigation/navigation-controller.ts`: walking at the stored speed with `clampToWalkable` (2.1, 2.3), the hold-to-look Pointer_Look_Mode without the Pointer Lock API (2.2; design choice 12), camera moves that animate or, under reduced motion, jump (9.5), moving to an Overview_Map point within 1 second (2.5), placing the camera at the Hall_Entrance on opening a Data_Hall (1.8, 5.29), Go_To and search-result moves through `facePanel` and `whichFace` that open the result's Data_Hall first (2.7, 5.9), Next_Issue (2.8), moving to the Rear_Panel from the details (4.17), facing the other panel (9.12), and the clamp after a Layout change (6.9)
    - _Requirements: 1.8, 2.1, 2.2, 2.3, 2.5, 2.7, 2.8, 4.17, 5.9, 5.29, 6.9, 9.5, 9.12_
  - [x] 16.2 Implement the input controller
    - `packages/client/src/input/input-controller.ts`: dispatch keyboard and pointer events through the key map: pointer selection through `pickRay` (5.1, 5.18, 5.19), Interactive_Mode on a panel within Interaction_Distance (4.1) and out of it on Escape or when the camera moves beyond Interaction_Distance, keeping the selection (4.7), Escape or C clearing the selection when no panel is interactive (5.13), Tab over Equipment and within an interactive panel (9.2, 9.14), the comma key swapping the interactive panel (9.13), the Focus_Switch_Key (9.7, 9.8), N for Next_Issue, and M for the Overview_Map; announcements go through the live region
    - _Requirements: 4.1, 4.7, 5.1, 5.13, 5.18, 5.19, 9.1, 9.2, 9.7, 9.8, 9.12, 9.13, 9.14_
  - [x] 16.3 Write unit tests for navigation and input
    - With a fake clock: walking stops at the Walkable_Area edge, the Overview_Map move takes at most 1 second, reduced motion moves instantly, Escape leaves Interactive_Mode before it clears the selection, and walking beyond Interaction_Distance leaves Interactive_Mode with the selection kept
    - _Requirements: 2.1, 2.3, 2.5, 4.7, 5.13, 9.5_

- [x] 17. Wire the client entry point and the example
  - [x] 17.1 Wire `main.ts`
    - `packages/client/src/main.ts` and `index.html`: create the Settings, the BackendClient, the session controller, the store, the appearance registry with the Compute client part, the renderer, the Navigation_Controller, the input controller, and the Preact overlay tree; run the startup flow and apply the stored View_Layers on each Data_Hall list (10.15); open a Data_Hall from the Hall_Selector through the open flow (1.8, 6.12); show a plain message when WebGL 2 is not available
    - _Requirements: 1.7, 1.8, 6.12, 10.15_
  - [x] 17.2 Write an integration test of the client
    - `packages/client/test/app.integration.test.ts` under happy-dom with a fake backend (fake `fetch` and socket serving a generated `LayoutAndState`) and a null renderer: start up, open a Data_Hall, receive an update that turns Equipment Critical and removes the selected item, and check the store, the notifications, the cleared selection, and the overlays
    - _Requirements: 1.7, 1.8, 3.12, 5.14, 6.1, 6.12_
  - [x] 17.3 Serve the client in the example configuration
    - `packages/backend/config/example.simulated.json`: set `server.clientAssetsDir` to `../../client/dist/app` with a comment; root `start:example` also runs `npm run build --workspace=@rackwalk/client` before it starts the backend; update `example-config.test.ts` and `example.smoke.test.ts` so they pass when the client has not been built (the static route serves nothing until then)
    - _Requirements: none directly; this lets the example serve the Rackwalk_Client_

- [x] 18. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 19. Write the Benchmark_Walk harness and the owed measurements
  - [x] 19.1 Implement the Benchmark_Walk path, the window statistics, and the bench mode
    - `packages/client/src/bench/benchmark-walk.ts`: the fixed path of design choice 26 over the geometry: from the Hall_Entrance along the front aisle of a Row, the rear aisle of that Row at 0.6 m from the rear faces, the cross aisle under the Cable_Trays, a two-second stop in front of the Rack whose Equipment holds the most Components on the face that holds them, and back along an outer aisle, at 1.5 m/s facing along the path, at least 60 seconds
    - `packages/client/src/bench/window-stats.ts`: from frame timestamps with hidden intervals, the average of each 60-consecutive-second window, the slowest window, frame-time percentiles, and the longest time below 20 frames per second, with the first 30 frames left out as a warm-up
    - `packages/client/src/bench/bench-mode.ts`, loaded through a dynamic `import()` only when the page URL holds `bench`, so the main chunk stays clean: drive the camera along the path, and support the variants `lines` (Links as simple lines and no multisampling, without changing the stored settings), `nocull` (a `cullDisabled` flag that `RenderSettings` gains for the benchmark only), and `update` (time from the receipt of a State_Sync update to the first frame that shows it); record the time from navigation start to the first navigable frame; expose the results on `window.__rackwalkBench`
    - _Requirements: 8.1, 8.2, 8.3_
  - [x] 19.2 Write unit tests for the bench helpers
    - The path passes the front aisle, the rear aisle within Interaction_Distance of the Rear_Panels, the cross aisle under the trays, and the Rack with the most Components, stays in the Walkable_Area, and lasts at least 60 seconds; the window statistics give the known averages for synthetic timestamps and exclude the warm-up and hidden time
    - _Requirements: 8.1_
  - [x] 19.3 Add the backend bench entry for the client benchmark
    - `packages/backend/bench/support/scale-hall.ts`: move the in-process scale-target setup of `hall-data.perf.ts` here (the Compute_Extension and the fixture Extension at `FIXTURE_SCALE_COUNTS`, one Data_Hall, Migration_Rate and Fault_Rate 0, Refresh_Interval 300 s) together with its Change_Event probe, and let `hall-data.perf.ts` use it unchanged in behaviour; add the `clientAssetsDir` of the built client (`packages/client/dist/app`) and a helper that delivers 1,000 Change_Events through the probe, as the Requirement 7 benchmark does
    - _Requirements: 8.1, 8.2, 8.3_
  - [x] 19.4 Write the run-once client benchmark
    - `packages/backend/bench/client/benchmark-walk.walk.ts` with `packages/backend/vitest.client-bench.config.ts` (including only `bench/client/**/*.walk.ts`, so neither `npm test` nor the existing `npm run bench` runs it); add `playwright` to the backend `devDependencies`, the backend script `bench:client` = `vitest run --config vitest.client-bench.config.ts`, and the root script `bench:client` = `npm run bench:client --workspace=@rackwalk/backend`; the Playwright browsers are installed once by a developer
    - Start the scale hall of task 19.3, open the built client in Chromium at 1920×1080, and measure: the time to a navigable Hall_View over a connection throttled to 50 Mbps through the Chrome DevTools Protocol, with every View_Layer on (8.2); the Benchmark_Walk with every View_Layer on and the default Component_Draw_Distance, reporting each 60-second window and the slowest (8.1); the `lines` and `nocull` variants (the owed spike items on Link cost, Reduced_Detail_Mode gain, and cull gain); and a 1,000-change update delivered during the walk, timed from receipt to the first frame that shows it (8.3)
    - A `RACKWALK_BENCH_BROWSER` option runs the same walk in Edge (`msedge` channel), Firefox, or WebKit; the report prints the browser, the GPU renderer string, and the machine's CPU and memory, and fails when a bound of Requirement 8, criteria 1 to 3 is exceeded unless `RACKWALK_BENCH_REPORT_ONLY` is set, for machines below the Reference_Hardware
    - _Requirements: 8.1, 8.2, 8.3_

- [x] 20. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 21. Clean up after the first implementation run
  - [x] 21.1 Remove the duplicated hall state between the session controller and the store
    - `packages/client/src/app/store.ts`: actions that take the `DataHallListState`, the `DisplayedState`, and each `HallChangeSet` that `transport/hall-session.ts` already built, so the store holds the session's state instead of rebuilding its own copy from the raw responses and updates
    - `packages/client/src/app/bootstrap.ts`: remove the `tapClient` wrapper and connect the session's listener to those actions; keep the notifications, the selection reconciliation, and the banners driven from each update; one `DisplayedState` per open Data_Hall exists afterwards
    - Update `store.test.ts`, `bootstrap.test.ts`, and `test/app.integration.test.ts` so they pass
    - _Requirements: 6.1, 6.2, 6.12, 6.13_
  - [x] 21.2 Wire the hover tooltips
    - `packages/client/src/input/input-controller.ts`: on pointer movement, pick through `pickRay` at most once per frame and report the hovered Equipment item, Component, or Link; on keyboard focus of a Hall_View target, report that target
    - `packages/client/src/app/Shell.tsx` and `bootstrap.ts`: show `HallTooltip` from `overlays/Tooltip.tsx` with `tooltipContent` for the hovered or focused item, and hide it when nothing is hovered or focused
    - A DOM test that hovering and focusing show the tooltip of each kind and that leaving hides it
    - _Requirements: 3.11, 3.20, 3.21, 9.6_
  - [x] 21.3 Add the entity name to Component search results
    - `packages/contract/src/wire.ts`: `ComponentSearchRecord` gains `entityName`; `packages/backend/src/search/search-service.ts` fills it and keeps it current when the entity is renamed
    - `packages/client/src/search/search-panel.ts`: `labelResults` reads `entityName` from the record, so a Component in a Data_Hall that is not open is still labelled with its entity's name
    - Update the contract, backend search, route, and client search tests so they pass, with a case for an entity renamed between two pages
    - _Requirements: 2.6_
  - [x] 21.4 Checkpoint - Ensure all tests pass
    - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 22. Confirm the hall-model prerequisite of the zone blocks (Requirement 11; design choices 29 to 31)
  - Prerequisite: the zone-block tasks 23 to 29 depend on hall-model tasks 19 and 20 (`.kiro/specs/hall-model/tasks.md`; hall-model design choice 18): `LayoutAndState.racksPerRow` and the `{ change: "racks-per-row" }` HallChange (hall-model task 20.1), `DisplayedState.racksPerRow`, set by `fromLayoutAndState` and by `applyHallPart`, which also sets the change set's `hall` flag (hall-model task 20.2), and the `racks-per-row` change in `packages/client/test/support/state-diff.ts` (hall-model task 20.2). The Task Dependency Graph starts the zone-block waves with this task
  - Check that these exist in `packages/contract/src/wire.ts`, `packages/client/src/state/displayed-state.ts`, `packages/client/src/state/apply-hall-part.ts`, and `packages/client/test/support/state-diff.ts`. Where hall-model tasks 19 and 20 are not done, stop and ask the user instead of adding the fields here, because they belong to hall-model
  - Check that `arbLayoutAndState` in `packages/client/test/support/arb/hall-state.ts` passes the `racksPerRow` it draws on as `LayoutAndState.racksPerRow` (design, Testing Strategy); where it does not yet, make that one change, which is hall-view test support
  - Run `npm run build` and `npm run typecheck` once each and confirm that both pass before task 23 starts
  - _Requirements: 11.20, 11.22_

- [x] 23. Assign the Rows of a Data_Hall to zone blocks (`geometry/blocks.ts`)
  - [x] 23.1 Implement `assignBlocks`
    - New `packages/client/src/geometry/blocks.ts`: the branded `BlockId` (`zone:` followed by the zone name, or `regional`), `BlockKind`, and `BlockAssignment` as the design's Data Models give them, and the pure `assignBlocks(rows)` of design choice 29
    - Sort the Rows by `position`, then by identifier in code-unit order, with the one `byPositionThenId` that `placeHall` already uses (export it from `geometry/place-hall.ts` or move it to `blocks.ts` and import it there, so both orders come from one comparison)
    - Walk the sorted Rows: a Row whose `availabilityZone` is a string joins the Zone_Block of that exact string, which is created at its first Row; a Row whose `availabilityZone` is null joins the Regional_Block. With k Zone_Blocks, insert the Regional_Block, where it exists, at index ceil(k / 2) of the Zone_Block list
    - `assignBlocks` reads only `id`, `position`, and `availabilityZone` of each Row and never changes the Layout; the module imports neither `three` nor the DOM (design choice 3)
    - Nothing calls it yet, so the build stays green; task 24.2 uses it in `placeHall`
    - _Requirements: 11.1, 11.3, 11.4, 11.5_
  - [x] 23.2 Extend the geometry arbitraries for zones and Racks_Per_Row
    - `packages/client/test/support/arb/geometry.ts`, as the design's Testing Strategy lists them:
      - `arbDataHallLayout` draws its Rows' zones from up to five names, so k runs from 0 to 5 and both parities of ceil(k / 2) occur. It keeps null zones often and gains a `zoneOrder` choice between zones interleaved by position and zones listed one after the other. Blocks of one Row, of an odd count, and of an even count all occur, and a far side with one Row fewer is common
      - `arbGeometryOptions` gains `racksPerRow`, present or omitted, drawn from 1 to 50 with 20 and 50 often. It also draws values below 1, above 50, and fractional values, which `resolveOptions` replaces by 20
      - `arbPlacementInput()` draws a Layout and a Racks_Per_Row at least as large as its longest Row
      - `arbAddedRow(layout, mode)` draws one Row to add, with a fresh identifier, one to Racks_Per_Row Racks, and an Availability_Zone that is a zone of the Layout, a new zone, or none. With `mode: "end-of-block"` its position is above every Row of its block. With `mode: "any"` it takes any position and shifts the Rows at and after it by one. Both modes keep positions whole and distinct
      - `arbLayoutPair(racksPerRow)` draws two independent Layouts whose Rows fit within that Racks_Per_Row
    - `packages/client/test/support/arb/geometry.test.ts`: check that each new shape is generated: every k from 0 to 5, both `zoneOrder` choices, blocks of odd and even counts, every kind of `racksPerRow`, both `arbAddedRow` modes with whole distinct positions, and `arbLayoutPair` Rows within the given Racks_Per_Row
    - _Requirements: 11.1, 11.15, 11.17, 11.18, 11.22_
  - [ ]* 23.3 Write property test for block assignment
    - `packages/client/src/geometry/blocks.property.test.ts`, tagged `Feature: hall-view, Property 26: Block assignment follows the zones, the positions, and the middle`. The oracle groups and sorts the Rows directly, without `assignBlocks`. This task checks the assignment clauses; task 24.6 adds the clause on the placed Row spans to the same file
    - **Property 26: Block assignment follows the zones, the positions, and the middle**
    - **Validates: Requirements 11.1, 11.3, 11.4, 11.5**
  - [ ]* 23.4 Write unit tests for `assignBlocks`
    - `packages/client/src/geometry/blocks.test.ts`: k = 0, 1, 2, and 3 Zone_Blocks, each with and without a Row without an Availability_Zone; the example of design choice 30 (zone-a Rows 1, 3, 4; zone-b Rows 2, 5; Row 6 without a zone) gives zone-a, the Regional_Block, and zone-b; a zone named `regional` and an empty zone name are their own Zone_Blocks (`zone:regional`, `zone:`); the Layout is unchanged afterwards
    - _Requirements: 11.1, 11.3, 11.4, 11.5_

- [x] 24. Rewrite `placeHall` for the zone blocks (design choices 11, 12, 30, and 31)
  - [x] 24.1 Add `GeometryOptions.racksPerRow`
    - `packages/client/src/geometry/place-hall.ts`: `racksPerRow: number` in `GeometryOptions` and 20 in `DEFAULT_GEOMETRY_OPTIONS`. `resolveOptions` keeps a whole number within `CORE_SETTING_RANGES.racksPerRow` of `@rackwalk/contract` (1 to 50) and puts 20 in place of an absent, non-finite, fractional, or out-of-range value (design choice 31; Error Handling, "Racks_Per_Row absent, out of range, or exceeded")
    - The resolved value lands in `geometry.options`, so the `reuseOptions` comparison of `rePlaceHall` sees a change of it
    - The placement is unchanged by this sub-task, so every existing test still passes
    - _Requirements: 11.20, 11.22_
  - [x] 24.2 Place the blocks, the Rows, the aisles, the Walkable_Area, the Cable_Trays, and the Hall_Entrance
    - Types in `place-hall.ts`, as the design's Data Models give them: `HallSide`, `AisleKind`, `BlockPlacement`, `BlockAisle`, `HallGeometry.blocks` and `blockAisles`, `AisleSegment.kind`, and `RowPlacement.block`, `side`, `indexInBlock`, and `indexOnSide` in place of `column` and `indexInColumn`; the lookup `blockOfRow(geometry, row)`; remove `nearColumnEnd`
    - Across the hall (design choice 30): R is the larger of `options.racksPerRow` and the Rack count of the longest Row, which is the defensive widening of design choice 31. Each side is S = a + 0.6 + 0.6 R wide; the near side runs from x = 0 to S, the cross aisle from S to S + c, and the far side to 2 S + c, with the spine at S + c / 2. Each Row's inner end is at the cross aisle, its Cooling_Unit (`placeCoolingUnit`, by `side`) at its outer end, and its end aisle to the side wall a + 0.6 (R − r) wide. A Row without Racks has a zero-length footprint at the cross aisle and no Cooling_Unit
    - Along the hall: the blocks of `assignBlocks` start at z_0 = a, and z_(b+1) = z_b + L_b + g with g = 1.5 a (`BLOCK_AISLE_FACTOR`). The far wall stands at Z = z_(B−1) + L_(B−1) + a, and at Z = a for a Data_Hall without Rows. Row i of a block stands on the near side when i is even and on the far side when i is odd, with index j = floor(i / 2) on its side, its footprint from z_b + j (D + a), facing −z when j is even and +z when j is odd
    - The aisles: the front aisle and the rear aisle of every Row with its `kind` (`shared`, `outer`, or `block`) as design choice 30 lists them, including the outer aisle and the open Row band of a far side that holds one Row fewer. Each Block_Aisle runs from side wall to side wall with its `near`, `far`, and `crossing` parts and `between` (the block nearer the Hall_Entrance first). Also the floor `band` of each block between the centre lines of the Block_Aisles around it, the `outline` a / 2 inside the side walls and a / 2 beyond `rowsSpan`, and `crossEntries`
    - The Walkable_Area: `bounds` from x = 0 to 2 S + c and from z = 0 to Z, and `obstacles` from the Row footprints with their Cooling_Units; `isWalkable` and `clampToWalkable` keep their code
    - The Cable_Trays: each Row's tray over its centre line from its outer end to the spine, and the cross tray along the spine from z_0 + D / 2 to the centre line of the last Row band, through every block and every Block_Aisle, so every Row tray meets it
    - The Hall_Entrance at (S + c / 2, 1.6, a / 2) with heading 0 and pitch 0 (design choice 12); the door stays on the spine in the wall behind it. Until task 25.1, `placeDecoration` receives the Rows of each side of each block as one of its Row lists
    - Rewrite the file header, which describes two columns, for the blocks
    - Keep `npm run build` and `npm run typecheck` green: replace every read of `column`, `indexInColumn`, and `nearColumnEnd` in `packages/client/src` and `packages/client/test` by the new fields with the smallest change that compiles, such as `side === "near"` for column 0. Tasks 25 to 27 change what each reader does. Task 28 updates the assertions that hold today's arrangement, so until then only the tests that task 28 lists may fail
    - _Requirements: 1.8, 1.9, 10.11, 11.1, 11.2, 11.6, 11.7, 11.8, 11.9, 11.10, 11.11, 11.16, 11.20, 11.21, 11.22_
  - [x] 24.3 Add the Block_Aisles to the floor sample arbitrary
    - `packages/client/test/support/arb/geometry.ts`: `arbFloorSample` takes the Block_Aisles of `HallGeometry.blockAisles` as walkways besides the aisle segments and the cross aisle (design, Testing Strategy)
    - _Requirements: 11.19_
  - [x] 24.4 Restate Property 1 for the blocks
    - `packages/client/src/geometry/place-hall.validity.property.test.ts`, tagged `Feature: hall-view, Property 1: Hall geometry is deterministic and valid`: the generators draw zones and Racks_Per_Row from task 23.2; the column order and `indexInColumn` checks leave this file, because Property 28 (task 24.8) checks the side and `indexOnSide`; `checkAisles` gains the Block_Aisles. This sub-task replaces assertions of an existing test, so it is not optional
    - **Property 1: Hall geometry is deterministic and valid**
    - **Validates: Requirements 1.1, 1.9, 11.1, 11.16**
  - [ ]* 24.5 Write unit tests for the block placement
    - `packages/client/src/geometry/place-hall.blocks.test.ts`, with the examples of the design's Testing Strategy:
      - The default widths: a 4.5 m Block_Aisle, 15.6 m sides, and a floor 33.6 m wide, or 69.6 m at a Racks_Per_Row of 50. The Hall_Entrance is on the spine, half an aisle width from the wall behind it
      - The example plan of design choice 30: the sides and facings of Rows 1, 3, 4, 6, 2, and 5, L = 5.4 m for zone-a, and the far side's Row 3 with an outer aisle and an open Row band behind it
      - `resolveOptions` replaces 0, 51, 2.5, and an absent value by 20
      - A Row longer than Racks_Per_Row widens both sides and does not cross the cross aisle
      - A Data_Hall without Rows has its far wall at z = a
    - _Requirements: 1.8, 11.6, 11.7, 11.8, 11.20, 11.21_
  - [ ]* 24.6 Add the placed-span clause to the Property 26 test
    - `packages/client/src/geometry/blocks.property.test.ts`: the Row spans of the placed blocks follow one another along the hall in the order of `assignBlocks`, from the wall behind the Hall_Entrance
    - **Property 26: Block assignment follows the zones, the positions, and the middle**
    - **Validates: Requirements 11.4**
  - [ ]* 24.7 Write property test for the block partition and the Block_Aisles
    - `packages/client/src/geometry/place-hall.bands.property.test.ts`
    - **Property 27: The blocks partition the Rows and the floor, with a Block_Aisle between each two**
    - **Validates: Requirements 11.2, 11.8, 11.15**
  - [ ]* 24.8 Write property test for side, facing, and aisles
    - `packages/client/src/geometry/place-hall.sides.property.test.ts`
    - **Property 28: Side, facing, and aisles follow the order within the block**
    - **Validates: Requirements 11.6, 11.7, 11.9**
  - [ ]* 24.9 Write property test for a Row added at the end of its block
    - `packages/client/src/geometry/place-hall.stability-sides.property.test.ts`; inputs from `arbPlacementInput` and `arbAddedRow(layout, "end-of-block")`
    - **Property 29: A Row added at the end of its block moves no Row to the other side or turns it**
    - **Validates: Requirements 11.17**
  - [ ]* 24.10 Write property test for the shift of the other blocks
    - `packages/client/src/geometry/place-hall.stability-shift.property.test.ts`; inputs from `arbPlacementInput` and `arbAddedRow(layout, "any")`. The oracle compares each block's placements before and after by the translation that its first Row's footprint gives, within 1e-9 m, without `assignBlocks` or `placeHall` in the expected values
    - **Property 30: Every other block keeps its geometry up to one shift along the hall**
    - **Validates: Requirements 11.18**
  - [ ]* 24.11 Write property test for walkable, reachable aisles
    - `packages/client/src/geometry/place-hall.reachability.property.test.ts`; uses `arbFloorSample` of task 24.3
    - **Property 31: Every aisle and every Block_Aisle is walkable and reachable from the Hall_Entrance**
    - **Validates: Requirements 1.9, 11.10, 11.19**
  - [ ]* 24.12 Write property test for the fixed cross aisle and side walls
    - `packages/client/src/geometry/place-hall.width.property.test.ts`; inputs from `arbLayoutPair(racksPerRow)`
    - **Property 32: Racks_Per_Row fixes the cross aisle and the side walls**
    - **Validates: Requirements 11.20, 11.21, 11.22**

- [x] 25. Recompute the readers of the hall geometry (design, "Readers of the hall geometry" and "Hall geometry interfaces for hall-polish")
  - [x] 25.1 Place the decoration over the sides of each block
    - `packages/client/src/geometry/place-hall.ts`, `placeDecoration`: take the Rows of each side of each block in place of the Rows of each column. The Cooling_Units keep their `end` (`start` on the near side, `end` on the far side). The Cold_Aisles and Hot_Aisles (`TemperatureAisle`) and their aisle signs pair only neighbouring Rows on one side of one block, never across a Block_Aisle or an outer aisle
    - The Light_Fixtures: add the `LightedAisleKind` `block` and one Light_Fixture of that kind along the centre line of each Block_Aisle on each side of the cross aisle, and none along a Block_Aisle for the Rows beside it. The cross fixture runs the length of the spine
    - The floor, the ceiling, and the walls cover the new `bounds`, and the door stays on the spine in the wall behind the Hall_Entrance
    - This task gives hall-polish its geometry inputs (hall-polish Requirement 5, criteria 2 to 4 and 14; Requirement 6, criterion 1). The drawing rules stay hall-polish's
    - Keep every exhaustive switch over `LightedAisleKind` compiling, such as those in `renderer/lighting.ts` and `renderer/decoration-layer.ts`, which otherwise need no change
    - _Requirements: 11.7, 11.8_
  - [x] 25.2 Check the routes of the Links through the cross tray
    - `packages/client/src/geometry/link-route.ts`: no code change is expected, because the cross tray of task 24.2 still meets every Row tray at the spine. Rewrite the comments that name columns. Confirm that a Link between two blocks runs along the spine from one Row tray's z to the other's, and that `link-route.lanes.property.test.ts` (hall-polish Requirement 8, criterion 3) passes unchanged
    - _Requirements: 10.7, 10.8, 11.11_
  - [ ]* 25.3 Write property test for the cross Cable_Tray
    - `packages/client/src/geometry/link-route.cross-tray.property.test.ts`
    - **Property 33: The cross Cable_Tray joins every Row tray through every block**
    - **Validates: Requirements 10.8, 11.11**
  - [x] 25.4 Check the beacon sight lines and restate Property 2
    - `packages/client/src/geometry/beacons.ts`: no code change is expected beyond the comments. The viewpoints stand on each face's aisle centre line, which for a face onto a Block_Aisle is the Block_Aisle's centre line, 0.6 + 0.75 a from the Row's centre line (design choice 11)
    - `packages/client/src/geometry/beacons.visibility.property.test.ts`, tagged `Feature: hall-view, Property 2: Every Rack_Beacon in a Row is visible from either end`: generate zone Layouts and Racks_Per_Row from task 23.2, so faces onto Block_Aisles and the 1.2 m minimum aisle width occur. `beacons.rises.property.test.ts` runs on the same generators. This sub-task replaces the inputs of an existing test, so it is not optional
    - **Property 2: Every Rack_Beacon in a Row is visible from either end**
    - **Validates: Requirements 3.3**
  - [x] 25.5 Check the Hall_Entrance, the door, the Walkable_Area, the Floor_Guide, the camera, and the View_Link poses
    - `packages/client/src/navigation/navigation-controller.ts`: the camera starts at the Hall_Entrance on the spine, the Arrival_Transition runs from behind the door, and the clamp after a Layout change keeps the pitch (Requirement 6, criterion 9). The clamp covers a change that shifts a block under the camera and a change of Racks_Per_Row that moves the side walls. The Overhead_View reads the new `bounds`
    - `packages/client/src/navigation/floor-guide.ts`: the Floor_Guide's corner graph is built from the obstacles of the new geometry, with about 220 corners for 55 Rows, and its paths reach every Block_Aisle
    - `packages/client/src/renderer/camera.ts`: the far plane follows the hall's diagonal, about 135 m at the scale target
    - `packages/client/src/overlays/view-link.ts`: opening a View_Link places the camera at its hall coordinates in the geometry of the moment, clamped into the Walkable_Area, with the named Hall_Item or Group_Entity selected, whatever arrangement was in effect when it was written (Requirement 11, criterion 14; decisions item 50)
    - No code change is expected; change a module only where it still assumes two columns
    - _Requirements: 1.8, 2.3, 6.9, 11.10, 11.14, 11.19_
  - [ ]* 25.6 Write example tests for the entrance, the clamp, the Floor_Guide, and the View_Link poses
    - `packages/client/src/overlays/view-link.blocks.test.ts`: a View_Link written under the two-column arrangement opens at its coordinates in the block geometry, clamped into the Walkable_Area, with its item selected
    - `packages/client/src/navigation/navigation-controller.blocks.test.ts`: the Hall_Entrance and the door are on the spine; a Row added near the Hall_Entrance that shifts the block under the camera, and a `racks-per-row` change, both leave the camera in the Walkable_Area with its pitch; a Floor_Guide path reaches a Row in the last block through the Block_Aisles
    - _Requirements: 1.8, 6.9, 11.14, 11.19_
  - [x] 25.7 Walk the Benchmark_Walk and the Guided_Walk over the blocks
    - `packages/client/src/bench/benchmark-walk.ts`: take the outer end of the walked Row from `row.side`, the smaller x on the near side and the larger x on the far side (design choice 26). The cross-aisle leg runs under the cross Cable_Tray through every block and every Block_Aisle to the far end. The return runs along the far outer aisle, the end aisle at x = a / 2 on the near side, and the near outer aisle, and passes every Block_Aisle where it meets the side wall. Every leg stays in the Walkable_Area at every aisle width, and the loop lasts at least 60 seconds
    - The Guided_Walk walks the same loop through `walkLegs` and `legCaption`, and the captions keep their text (hall-polish Requirement 20, criterion 6)
    - _Requirements: 8.1, 11.10_
  - [x] 25.8 Order the Position_Readout model by side and block
    - `packages/client/src/overlays/position-readout-model.ts`: `columnRows` becomes the Rows of one side in hall order (block index, then `indexOnSide`), and `byHallOrder` sorts by side, block index, and `indexOnSide`. The naming of the block and of the Block_Aisle stays hall-polish's (hall-polish Requirement 10, criteria 14, 19, and 20), which reads `blocks`, `blockAisles`, and `blockOfRow`
    - _Requirements: 11.6, 11.10_
  - [x] 25.9 Add the Block_Aisles to the static hall render model
    - `packages/client/src/render-model/static-hall.ts`: add the aisle strips of the near and far parts of each Block_Aisle. The crossing part is the cross aisle's strip. The Row signs keep their text and move with their Row, and `NO_AVAILABILITY_ZONE_TEXT` stays exported for task 27.1
    - _Requirements: 1.3, 1.9, 11.8_
  - [x] 25.10 Pass Racks_Per_Row from the displayed state to the geometry
    - `packages/client/src/renderer/hall-renderer.ts`: `#geometryOptions(state)` adds `racksPerRow: state.racksPerRow`
    - `packages/client/src/renderer/hall-change-plan.ts`: on each change set, compare `state.racksPerRow` with `geometry.options.racksPerRow` and re-place the geometry when they differ, as for a Layout change, without re-placing on the change set's `hall` flag alone (design choice 31)
    - _Requirements: 6.1, 6.2, 11.20, 11.22_
  - [ ]* 25.11 Write example tests for the Racks_Per_Row change
    - `packages/client/src/renderer/hall-change-plan.racks-per-row.test.ts`: a `racks-per-row` change re-places the geometry and moves the side walls; a `hall`-flag change of the Data_Hall's Health_State alone does not re-place; a `DisplayedState` without the value places with 20
    - _Requirements: 11.20, 11.22_
  - [x] 25.12 Keep the Next_Issue and Tab orders on the Row positions
    - `packages/client/src/navigation/next-issue.ts` and `packages/client/src/a11y/focus-order.ts` need no code change, because their orders follow the Row positions of the Layout, not the blocks (decisions item 44)
    - Restate Property 8 in `packages/client/src/navigation/next-issue.property.test.ts` and Property 21 in `packages/client/src/a11y/focus-order.property.test.ts` with the zone Layouts of task 23.2. Both include a Layout whose zones are interleaved by position, so the block order and the position order differ. These sub-tasks replace the inputs of existing tests, so they are not optional
    - **Property 8: Next_Issue ordering, facing, and wrap**
    - **Property 21: Keyboard focus order and the Focus_Switch_Key restore**
    - **Validates: Requirements 2.8, 4.22, 9.2, 9.7, 9.8, 9.14**
  - [x] 25.13 Check the size of the floor at the scale target and report it with the bounds of Requirement 8
    - `packages/client/src/geometry/place-hall.scale.test.ts`: 55 Rows in three Zone_Blocks and the Regional_Block at the default options give a floor 33.6 m wide and at most 129.3 m deep. The depth equals Z = (Σ n_b)(D + a) + a + 0.5 a (B − 1). The floor is 69.6 m wide at a Racks_Per_Row of 50, where the longest Row aisle, 33.6 m, stays below the 40 m maximum of the Component_Draw_Distance (design choice 27). Correct any comment in `settings/settings.ts` that gives the old aisle length
    - `packages/client/src/bench/bench-mode.ts`: add the floor's width and depth and the loop length of the Benchmark_Walk to `window.__rackwalkBench`. `packages/backend/bench/client/benchmark-walk.walk.ts` prints them with the results, so each measurement of Requirement 8, criteria 1 to 3 records the block geometry it ran on. The bounds keep their text
    - _Requirements: 8.1, 8.2, 8.3_

- [x] 26. Keep `rePlaceHall` equal to `placeHall` over the blocks
  - [x] 26.1 Rewrite the re-placement notes for the blocks
    - `packages/client/src/geometry/re-place-hall.ts`: rewrite the header comment, which names the moves "along its column" and "a longer Row widens its column". A Row added to block b leaves the blocks before b in place while b keeps its index. It moves every later block by one translation when L_b changes, and it can move one Zone_Block from beyond the Regional_Block to before it when a new Zone_Block makes ceil(k / 2) grow (decisions item 45). No Row widens a side, and a change of `options.racksPerRow` moves the frame and every Row
    - Confirm that the second pass finds the moved Rows through `keepsEquipment` with no new case. Change code only where a result differs from `placeHall(dataHall, options)`
    - _Requirements: 6.1, 6.2, 8.3, 11.18, 11.20_
  - [ ]* 26.2 Write unit tests for re-placement over the blocks
    - `packages/client/src/geometry/re-place-hall.blocks.test.ts`: a Row added near the Hall_Entrance shifts every later block; a new Zone_Block moves one Zone_Block from beyond the Regional_Block to before it; a change of `racksPerRow` moves the frame and every Row; each result equals `placeHall(dataHall, options)`
    - _Requirements: 6.1, 6.2, 11.18, 11.20_

- [x] 27. Draw the block outlines on the Overview_Map
  - [x] 27.1 Implement `blockOutlines`
    - `packages/client/src/overlays/overview-map-model.ts`: the `BlockOutline` type of the design and the pure `blockOutlines(geometry)`, one outline per block of `geometry.blocks` in hall order, with `BlockPlacement.outline` as its rectangle
    - The label is the Availability_Zone name, or `NO_AVAILABILITY_ZONE_TEXT` ("No Availability Zone") of `render-model/static-hall.ts` for the Regional_Block. The `labelLayout` lies in the cross aisle, rotated 90 degrees to run along the hall from `outline.minZ + a`, at the largest size up to `BLOCK_LABEL_MAX_SIZE` = 1.0 m that fits within the cross aisle less `LABEL_MARGIN` on each side and within the outline's length
    - A block whose Rows hold no Rack still gets its outline and label, and the map's view grows with `bounds`
    - _Requirements: 11.12_
  - [x] 27.2 Draw the outlines and their names
    - `packages/client/src/overlays/OverviewMap.tsx`: draw each outline as an unfilled rectangle with a stroke of 0.1 m in the dash-dot pattern `BLOCK_OUTLINE_DASH` = "0.9 0.25 0.1 0.25", and its label as text in metres on an opaque chip of the map background. Give each outline a `<title>` with its label and list it in the map's accessible description
    - The Block_Tint and its contrast are hall-polish's (hall-polish Requirement 28, criterion 20)
    - _Requirements: 9.6, 11.12, 11.13_
  - [ ]* 27.3 Write property test for the block outlines
    - `packages/client/src/overlays/overview-map-model.blocks.property.test.ts`
    - **Property 34: Each block has one outline and name on the Overview_Map**
    - **Validates: Requirements 11.12**
  - [ ]* 27.4 Write DOM tests for the block outlines
    - `packages/client/src/overlays/OverviewMap.blocks.test.ts` under happy-dom (`// @vitest-environment happy-dom`):
      - The outline's dash pattern differs from every Rack_Kind outline stroke: solid, double, dashed "0.16 0.08", dotted, and thick
      - It also differs from every mark path style: the corner brackets, the chevrons, the change bar "0.12 0.08", and the Filter zigzag
      - The Regional_Block's label is "No Availability Zone", and each outline carries its `<title>`
      - `axe-core` passes on the map
    - _Requirements: 11.12, 11.13_

- [x] 28. Update the tests and baselines that hold today's arrangement (design, "Tests and baselines that hold today's arrangement")
  - [x] 28.1 Restate the geometry tests for the blocks
    - `src/geometry/place-hall.test.ts`: "lays the Rows out in two columns around one cross aisle", the facing test, the Cable_Tray test (now with the cross tray through every block), and the default-options test, whose cross aisle position and floor size followed `nearColumnEnd` and now follow Racks_Per_Row
    - `src/geometry/place-hall.room.test.ts`: the Cooling_Unit end by `side` in place of `placement.column`, and the one cross Light_Fixture, now joined by the Block_Aisle fixtures
    - `src/geometry/place-hall.cooling.property.test.ts`, `src/geometry/place-hall.decoration.property.test.ts`, `src/geometry/place-hall.clamp.property.test.ts` (Property 5), and `src/geometry/place-hall.agreement.property.test.ts`: their walkways gain the Block_Aisles, the end-aisle width becomes a + 0.6 (R − r), and the Cold_Aisle and Hot_Aisle pairs are those of one side of one block. These files carry hall-polish properties that hall-polish restates; this task changes only the geometry they expect
    - _Requirements: 1.9, 2.3, 6.9, 11.7, 11.8, 11.21_
  - [x] 28.2 Restate the re-placement, Link route, and beacon tests
    - `src/geometry/re-place-hall.test.ts`: its edits that widened a column become edits that shift later blocks, plus a change of `racksPerRow` that moves the frame
    - `src/geometry/link-route.test.ts`: "lays out the four Rows in two columns" and the routes between columns and in the same z band of both columns become routes between the two sides of one block and between blocks
    - `src/geometry/beacons.test.ts` and `src/geometry/beacons.decoration.test.ts`: recompute the viewpoint coordinates and the hall cases with wide aisles, and add faces onto Block_Aisles
    - _Requirements: 3.3, 10.8, 11.11, 11.18_
  - [x] 28.3 Restate the bench and overlay tests
    - `src/bench/benchmark-walk.test.ts`: the cases "in the near column" and "in the far column" become the near and the far side; the cross-aisle leg runs through the Block_Aisles; the Guided_Walk captions of `walkLegs` keep their text
    - `src/overlays/position-readout-model.test.ts` and `src/overlays/PositionReadout.test.ts`: the cross-aisle and end-aisle cases built on columns
    - `src/overlays/overview-map-model.test.ts` and `src/overlays/OverviewMap.test.ts`: the view box, which grows with the fixed side widths
    - _Requirements: 8.1, 11.12, 11.20_
  - [x] 28.4 Restate the test support and the preservation structure checks
    - `test/support/fixed-hall.ts`: the fixture halls gain zones and `racksPerRow`
    - `test/support/arb/geometry.test.ts`: task 23.2 extended it; confirm that it passes with the geometry of task 24.2
    - `test/low-equipment-visible.preservation.property.test.ts`: the checks that `column`, `indexInColumn`, and the cross aisle width are preserved become checks of `block`, `side`, `indexInBlock`, and `indexOnSide`, and of the Hall_Entrance on the cross aisle. This sub-task leaves the digests to task 28.6
    - _Requirements: 1.8, 11.1, 11.6_
  - [x] 28.5 Recompute the hard-coded coordinates
    - `src/navigation/pick.test.ts`, `src/navigation/off-screen.test.ts`, `src/navigation/navigation-controller.test.ts`, `src/navigation/face-panel.test.ts`, `src/render-model/draw-set.test.ts`, `src/render-model/component-instances.test.ts`, `src/render-model/static-hall.test.ts`, `src/renderer/highlight-layer.test.ts`, `src/renderer/hall-change-plan.test.ts`, and `src/renderer/floor-guide-layer.test.ts` hold camera positions or expected points in today's arrangement. Check each file. Most build a one-Row or two-Row hall, whose Racks move along x to the fixed side widths. Update the expected points and camera poses where they move, and derive them from the geometry instead of literals where the test allows
    - _Requirements: 4.1, 5.1, 10.1, 10.6, 11.20_
  - [x] 28.6 Re-record the low-equipment digest baseline, after inspecting the change
    - `test/support/low-equipment-baseline.json`, written by `test/low-equipment-visible.preservation.property.test.ts`. Start only after tasks 24 to 27 and 28.1 to 28.5 are done, with every other client test passing
    - Run the file once without the variable and note which case IDs fail. Then check the failures before recording anything; never accept a new digest unchecked:
      - Print the canonical JSON (`test/support/digest.ts`) of several failing cases of each group, once from the commit before task 24.2 and once on the current code, and diff the two
      - Each difference must be a placement that the blocks move on purpose: a Row translated along the hall, Racks moved along x to the fixed side widths, a Block_Aisle, or a changed floor or bounds
      - A changed Rack_Slot height, face size, Component area, pitch, or anything else that design choices 29 to 31 do not explain is a defect. Fix it in the code and do not record it
    - Then save a copy of the file, record every group once with `RACKWALK_RECORD_BASELINE` set to `1` for that one test file (in pwsh, `$env:RACKWALK_RECORD_BASELINE = "1"`, then run `npx vitest run packages/client/test/low-equipment-visible.preservation.property.test.ts` from the workspace root, then `Remove-Item Env:RACKWALK_RECORD_BASELINE`). Review the JSON diff: the seed stays the same, and only the case IDs noted above change
    - Extend the `about` text in the test file to name this revision: hall-view task 28.6 re-recorded every group once for the zone blocks of Requirement 11 (design choices 29 to 31; decisions items 43 to 53), which move the Rows along the hall and fix the side widths on purpose. Run the file once more without the variable and confirm that it passes
    - _Requirements: 11.1, 11.20_
  - [x] 28.7 Re-record the component-labels digest baseline where it changed, after inspecting the change
    - `test/support/component-labels-baseline.json`, written by `test/component-labels-and-markers.preservation.property.test.ts`. Run the file once without the variable. Its digests leave out `center`, `size`, and the label frame, so it may pass unchanged. In that case keep the file and its `about` text as they are
    - Where cases fail, inspect them as task 28.6 states before recording anything; never accept a new digest unchecked. Each difference must be explained by the block placement and must leave the label text, the label colour, the health, the icon, and the appearance unchanged. Fix any other difference in the code
    - Then record once with `RACKWALK_RECORD_BASELINE=1` for that one test file, review the JSON diff, extend the `about` text in the test file to name hall-view task 28.7 and the zone blocks, and run the file once more without the variable
    - _Requirements: 10.4, 11.1_
  - [x] 28.8 Check the camera poses of the browser suites
    - `test/browser/hall-patterns.browser.ts`, `test/browser/draw-calls.browser.ts`, `test/browser/see-through.browser.ts`, `test/browser/hall-shading.browser.ts`, and `test/browser/keyboard-focus.browser.ts` place cameras in fixed halls. Check each pose against the new geometry of `test/support/fixed-hall.ts`, and update each pose that no longer faces what the test expects
    - Where the Playwright browsers are installed, run `npm run test:browser --workspace=@rackwalk/client` once (never in watch mode). If a suite compares images, inspect each changed image and accept only the differences that the block arrangement explains; never update an image unchecked. `npm test` does not run these suites
    - _Requirements: 3.3, 9.7, 9.10_

- [x] 29. Final checkpoint - Ensure all tests pass after the zone blocks
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, never in watch mode. Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP: every property, unit, DOM, integration, and browser-mode test. The test support that those tests use (the arbitraries and the test-only diff in tasks 3.3 and 4.4) is not optional, because the bench path and later tests also rely on it; it never reaches the build output.
- Each property test implements one design property, runs at least 100 fast-check iterations through the shared `vitest.setup.ts`, sits next to the source file it covers as `<name>.<topic>.property.test.ts`, and is tagged `Feature: hall-view, Property {number}: {property text}`. Properties 6 and 7 are backend tests, because the search ordering and paging run on the backend; all others are client tests.
- Pure client modules (state, geometry, navigation math, selection, health, render-model, settings, status, perf, hall-selector, search, a11y models, input key map, bench helpers) import neither `three` nor the DOM, and no non-test `src/` file imports `vitest`, `fast-check`, `happy-dom`, or `axe-core`.
- DOM tests are `*.test.ts` files that render with Preact's `h` and opt into happy-dom with a `// @vitest-environment happy-dom` docblock, because the root Vitest include and the `noUndeclaredDependencies` globs name `*.test.ts` only. Component sources are `.tsx`.
- The Vite bundle is built by the client's own `build` script, not by the root `npm run build`, until the user confirms a steering update (design, "Backend and contract changes this spec requires"). Task 2.1 also adds `**/vite.config.ts` to the Biome globs, which needs the same confirmation.
- Running the client benchmark on the Reference_Hardware and in Edge, Firefox, and Safari is a measurement that a person makes with the script of task 19.4. Once those runs are done, the spike code can be deleted as `rendering-spike.md` states.
- The Rackwalk_Settings live in `localStorage` until access-and-audit moves them to the Rackwalk_Backend (design choice 8). Front_Panels and Rear_Panels are read-only until vm-operations adds Operation controls.
- The zone-block tasks 22 to 29 (Requirement 11) need hall-model tasks 19 and 20 first, for `LayoutAndState.racksPerRow`, the `racks-per-row` HallChange, and `DisplayedState.racksPerRow`. Task 22 checks for them and is the first zone-block wave in the graph below.
- From task 24.2 to task 28, `npm run build` and `npm run typecheck` pass. The only tests that may fail are those that task 28 lists, because they assert the two-column arrangement. Task 29 is the first checkpoint after the rewrite at which every test passes.
- Restating Properties 1, 2, 8, and 21 (tasks 24.4, 25.4, and 25.12) and updating existing tests (task 28) change tests that already exist, so those tasks are not optional. The new property and example tests of tasks 23 to 27 are marked `*`.
- A digest baseline or browser image is never re-recorded unchecked. Tasks 28.6 to 28.8 compare the outputs behind each changed digest or image with the ones before, and they record only the changes that the block arrangement explains.
- A person re-runs the client benchmark of task 19.4 on the block geometry on the Reference_Hardware and in the other browsers. Task 25.13 makes its report state the floor it ran on.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1"] },
    { "id": 1, "tasks": ["1.2", "1.6", "2.2", "3.1", "4.1"] },
    { "id": 2, "tasks": ["1.3", "1.4", "1.5", "3.2", "3.3", "4.2", "4.3", "4.4", "5.1"] },
    { "id": 3, "tasks": ["1.7", "3.4", "3.5", "4.5", "4.6", "4.7", "4.8", "5.2", "5.3"] },
    { "id": 4, "tasks": ["5.4"] },
    { "id": 5, "tasks": ["6"] },
    { "id": 6, "tasks": ["7.1", "7.2", "8.1", "8.2", "8.3", "10.1", "10.3", "10.5", "10.7", "11.1", "11.3", "11.5"] },
    { "id": 7, "tasks": ["7.3", "7.4", "7.5", "7.6", "8.4", "8.5", "8.6", "8.7", "9.1", "9.2", "10.2", "10.4", "10.6", "10.8", "11.2", "11.4", "11.6", "11.7"] },
    { "id": 8, "tasks": ["7.7", "9.3", "9.4", "9.5", "9.6", "9.7"] },
    { "id": 9, "tasks": ["12"] },
    { "id": 10, "tasks": ["13.1", "14.2", "14.6", "15.1"] },
    { "id": 11, "tasks": ["13.2", "14.1", "15.2", "15.3", "15.4", "15.5"] },
    { "id": 12, "tasks": ["13.3", "14.3", "14.4", "14.5", "14.7", "14.9", "15.6", "16.1"] },
    { "id": 13, "tasks": ["14.8", "14.10", "15.7", "16.2"] },
    { "id": 14, "tasks": ["16.3", "17.1"] },
    { "id": 15, "tasks": ["17.2", "17.3"] },
    { "id": 16, "tasks": ["18"] },
    { "id": 17, "tasks": ["19.1", "19.3"] },
    { "id": 18, "tasks": ["19.2", "19.4"] },
    { "id": 19, "tasks": ["20"] },
    { "id": 20, "tasks": ["21.1", "21.3"] },
    { "id": 21, "tasks": ["21.2"] },
    { "id": 22, "tasks": ["21.4"] },
    { "id": 23, "tasks": ["22"] },
    { "id": 24, "tasks": ["23.1", "23.2"] },
    { "id": 25, "tasks": ["23.3", "23.4", "24.1"] },
    { "id": 26, "tasks": ["24.2"] },
    { "id": 27, "tasks": ["24.3", "24.4", "24.5", "24.6"] },
    { "id": 28, "tasks": ["24.7", "24.8", "24.9", "24.10", "24.11", "24.12", "25.1", "25.2", "25.4", "25.5", "25.7", "25.8", "25.9", "25.10", "25.12", "26.1", "27.1"] },
    { "id": 29, "tasks": ["25.3", "25.6", "25.11", "25.13", "26.2", "27.2", "27.3"] },
    { "id": 30, "tasks": ["27.4", "28.1", "28.2", "28.3", "28.4"] },
    { "id": 31, "tasks": ["28.5", "28.6", "28.7", "28.8"] },
    { "id": 32, "tasks": ["29"] }
  ]
}
```
