# Implementation Plan: hall-polish

## Overview

This plan gives the Hall_View of `@rackwalk/client` its finished look and adds the backend data that the look needs. hall-model, hall-view, access-and-audit, vm-operations, administration, network-topology, and generic-resources are built in `packages/`, so no task recreates the appearance registry, the hall geometry, the displayed state, the key map, the Rackwalk_Settings, the Layout_Mapper, the Extension declarations, the Provider_Supports, or the bench harness. Each task that changes an existing module also updates the existing tests that the change affects, so that they pass, and never weakens an assertion to make it pass.

The order follows the design. The pure client core comes first and is tested without WebGL: the colour and shading oracle and the hall palette, the Rack_Looks, the Quantity_Gauges and Color_By_Modes, the Rack_Frame geometry with recessed Equipment faces and its width budget, the shapes, the room Decoration, the cable lanes, and the text and size laws. The renderer layers follow, then the browser pixel tests, then navigation, interaction, and the Overlay_Panels. The backend comes next: the Middle_Out_Order and its re-placement, tags on Hosts and VMs, Health_Rule summaries, Console_Links, the new settings fields and their migration, and measured activity with the `ActivityQueue`. The client parts that read the new backend data come after the backend, and the plan ends with the all-three-Extensions benchmark profile and the Reduced_Detail_Mode measurements.

### Decisions that gate tasks

`decisions.md` items 1 to 16 and 48 to 52 waited for the user's confirmation. The user confirmed every one of them on 2026-11-30, as given, and task 1 recorded the answers. No item was rejected and none is open, so no task is blocked by an item. A task that names an item builds what the item confirms. Where a task also states what applied until the confirmation or on a rejection, that branch no longer applies. `design.md`, "Unconfirmed decisions this design depends on", lists the items as confirmed.

| Item | What was confirmed | Answer | Tasks that build it |
|---|---|---|---|
| 1 | The Short_Rack_Name in the Rack label | Confirmed | 10.4, 10.5, 13.1 |
| 2 | The Short_Row_Name on the Row sign | Confirmed | 10.4, 13.1 |
| 3 | The text fade and leave-out, the icon rule beside Status_LEDs, and Link dashes of at least 3 pixels | Confirmed | 9.5, 9.6, 10.1, 14.2, 14.3 |
| 4 | The brightness that varies between Links | Confirmed | 9.3, 14.3 |
| 5 | The Overhead_View | Confirmed | 19.12 |
| 6, 48 | Drawing only when needed | Confirmed; item 48 with the reading that `design.md` uses | 16 |
| 7 | The See_Through_Outline | Confirmed | 15.2, 17.4 |
| 8 | The Arrival_Transition | Confirmed | 21.3 |
| 9 | The run key | Confirmed | 19.10 |
| 10 | The inverted look | Confirmed | 28.1, 32.2 |
| 11 | The field-of-view setting | Confirmed | 19.9, 28.1, 32.2 |
| 12 | The Middle_Out_Order and the one-time re-placement | Confirmed, option B | 24 |
| 13 | The `tags` field of Hosts and VMs as a search field | Confirmed | 25.1, 25.5 |
| 14 | Health_Rule summaries and the plain reason in notifications | Confirmed | 26, 32.4, 32.5 |
| 15 | The Activity_Interval and the time of the last activity read | Confirmed | 29, 30, 32.6 |
| 16 | The Rack_Frame geometry | Confirmed | 6, 7, 9, 10.4, 10.5, and every later task that reads the Rack_Frame |
| 49 | Color_By_Modes offered only with their Extension | Confirmed | 4.4, 32.3 |
| 50 | The latest-value activity queue | Confirmed, option A | 29.5 |
| 51 | The run across the top cap and the rise into the Cable_Tray | Confirmed, option A | 9.1, 9.9 |
| 52 | The 35 percent dimming read as the contrast less 1 | Confirmed | 2.4, 20.5 |

### Points that these tasks settle

The design leaves these points open. Each choice follows the design's stated intent:

- **Keys of the new commands.** Design choice 16 lists the new commands, and decisions item 24 says that design chooses the keys, but no key is named. The tasks use these defaults, matched by `key` as `c`, `n`, and `m` are today: `?` Keyboard_Help, `o` Overhead_View, `z` zoom while held, `Backspace` Back, `r` Position_Readout announcement, `l` Legend, `i` Filter, `u` Settings_Panel, `h` hide panels, `f` full screen, `p` picture, `g` Guided_Walk, and `v` sound. Each feature task adds its own binding, and Property 24 (task 19.6) keeps them apart.
- **The Middle_Out_Order marker.** Design choice 24 stores a marker with each Data_Hall's Layout. Raising `STORED_LAYOUT_SCHEMA_VERSION` would make every stored Layout unusable, so task 24.5 adds a column to `stored_layout` through the schema migration of `sqlite-storage.ts`, and a row without it reads as placed before the Middle_Out_Order.
- **Where Property 27 runs.** The Testing Strategy lists Property 27 among the client properties, but it checks the `PUT /api/settings` route and the stored rows (Requirement 17, criteria 11 to 14), which the client cannot import. Task 28.4 runs it in `@rackwalk/backend`.
- **`CloudConnectionStatus`** is declared in `packages/contract/src/connection.ts`, not in `wire.ts` as "Components and Interfaces" lists it. Task 29.1 extends it there, with the Activity_Interval beside `lastActivityRead`, because the client cannot judge the staleness of Requirement 26, criterion 18 without the interval.
- **Activity gauges are shown only with their feature.** Requirement 26, criterion 17 provides the activity gauges "where the Cloud_Adapter reports those values", and a `QuantityGauge` holds no feature. Task 32.6 lays out an activity gauge or traffic mark only where the Capability_Set of the Data_Hall's Cloud_Connection includes the feature under which the field is declared.
- **The axe-core checks in the contrast modes** run in the browser suite, because happy-dom does not evaluate `forced-colors` or `prefers-contrast` (task 22.11).
- **Requirement 5, criterion 13** (Decoration out of the beacon sight lines) has no design property; task 9.10 adds a test for it.
- **Simulated tags** are drawn from a random stream of their own, derived from the Cloud_Connection's seed, so that the existing seed-pinned scenarios keep their draws (task 25.3).

Commands follow `rackwalk-tech.md` and always run once: `npm install`, `npm run build` (`tsc -b`), `npm run typecheck`, `npm test` (`vitest run`), and `npm run lint` (`biome check`), in that order, because typecheck and test use the build output of the workspace packages. The browser suite runs with `npm run test:browser --workspace=@rackwalk/client`, which `npm test` does not run. No task starts Vitest in watch mode, `tsc --watch`, `node --watch`, or the Vite dev server.

## Tasks

- [x] 1. Record the user's answers to the pending Additions to Confirm
  - [x] 1.1 Ask for and record the answers to decisions items 1 to 16 and 48 to 52
    - Ask the user for a decision on each of items 1 to 16 and 48 to 52 of `.kiro/specs/hall-polish/decisions.md`, with the chosen option for item 12 (A, B, or C), item 50 (A to D), and item 51 (A to C), and the reading of item 48
    - In `decisions.md`, mark each answered item "(user decision, <date>)" with the answer, rewrite the status paragraph to list the items confirmed, rejected, and still open, and state for each rejected item what applies instead (the criterion in force, or the fallback of the table in this plan's Overview)
    - In `.kiro/specs/hall-polish/design.md`, "Unconfirmed decisions this design depends on", mark each answered item as confirmed or rejected, so that every later task reads one list
    - An item that the user leaves open stays open; this task does not assume an answer
    - _Requirements: none directly; this gates the tasks that name decisions items 1 to 16 and 48 to 52_
  - [x] 1.2 Apply the proposed wording of the confirmed items
    - For each confirmed item of 1 to 15, change the criterion that it cites to its proposed wording: `.kiro/specs/hall-view/requirements.md` for items 1 to 11 and 14 (the Introduction; Requirement 1, criteria 2, 3, and 8; Requirement 2, criteria 1, 2, and 3; Requirement 3, criteria 4, 12, and 17; Requirement 8, criteria 1 and 4), `.kiro/specs/hall-model/requirements.md` for items 12 to 15 (Requirement 3, criteria 12, 13, 30, and 35 under option B; Requirement 8, criteria 7, 15, and 23; the contents of an Extension_Declaration in Requirement 9), `.kiro/specs/network-topology/requirements.md` for item 4 (Requirement 10, criterion 6), and the Extension_Declaration entry of the glossary in `.kiro/steering/rackwalk-product.md` for item 14
    - Item 16 changes no criterion; its confirmation is recorded by task 1.1 only
    - For each confirmed item of 48 to 52 that proposes new wording, change the criterion of `.kiro/specs/hall-polish/requirements.md` that it names (Requirement 21, criterion 1; Requirement 4, criterion 4; Requirement 26, criteria 11 and 12; Requirement 8, criterion 4; Requirement 14, criterion 2), and update the paragraph "Additions to Confirm" of that file
    - Change nothing for an item that is rejected or open
    - _Requirements: none directly; this keeps the specs in step with the confirmed items_

- [x] 2. Build the colour and shading oracle and the hall palette
  - [x] 2.1 Implement CIELAB and CIEDE2000
    - New `packages/client/src/a11y/colour.ts`: `Lab`, `labOf(hex)` (sRGB to linear light, XYZ under D65, CIELAB), `ciede2000(a, b)`, and `cielabChroma(hex)`, as "Components and Interfaces" gives them; the CIELAB hue angle that Property 23 reads is computed from `labOf`
    - Pure: no `three`, no DOM, no clock; `a11y/contrast.ts` stays unchanged and is reused
    - _Requirements: 1.8, 2.11, 4.11, 4.12, 5.3, 6.1_
  - [x] 2.2 Write unit tests for the colour functions
    - `packages/client/src/a11y/colour.test.ts`: the published test pairs of Sharma, Wu, and Dalal within 0.0001; `labOf` of white, black, and the sRGB primaries against published values; a neutral grey has a chroma below 0.5
    - Every CIEDE2000 and chroma criterion of this spec reads this oracle, so the test is required
    - _Requirements: 1.8, 2.11, 4.11, 4.12, 5.3, 6.1_
  - [x] 2.3 Add the hall palette
    - `packages/client/src/overlays/palette.ts`: `HALL_COLOURS`, beside the overlay palette, with the plain Rack_Frame tint `#333435`, the unit faces (appearance `#4f5761`, its alternate `#555d68`, plain unit `#5c6570`), the Blanking_Panel `#24272c`, the floor tile `#2a2d31`, the Cable_Tray and mast `#1c1f23`, the ceiling `#6a7079`, the Light_Fixture `#f6f6f6`, and the fog colour, which is also the clear colour, starting from today's `#1b1f24` of `renderer/hall-renderer.ts` (design choice 2; the table of "The shading model and Base_Lighting")
    - `HEALTH_COLOURS` and `OVERLAY_TEXT_STYLES` stay unchanged
    - _Requirements: 2.3, 2.4, 2.5, 2.6, 2.8, 7.1, 7.2, 7.4_
  - [x] 2.4 Implement the shading model
    - New `packages/client/src/render-model/shading.ts`: `CubeFace`, `ShadedFace`, `BASE_FACE_SHADES` (`py` 1.9; `pz` and `nz` 1.0; `px` and `nx` 0.25; `ny` 0.2), `onScreenColour` (the shade multiplies linear RGB, re-encoded to sRGB; `emissive` returns the surface colour on every face), `onScreenContrast` (composes `a11y/contrast.ts`), `applyFog(surfaceHex, distance, half)` with the exponential fog density of decisions item 29 (0.012 per metre) toward the fog colour of `HALL_COLOURS`, at half strength for status lights, and `dimFactor(Y, Y_f)` = (Y_f + 0.35 × (Y − Y_f)) / Y, which its callers clamp so that no linear channel exceeds 1 (design choice 15)
    - Export the shade, fog, and dim constants, so that the fragment shaders of tasks 13 and 14 use the same values
    - `dimFactor` follows decisions item 52 as proposed; if the user chooses the fixed cap of the item's alternative, change only this function and Property 23
    - _Requirements: 2.3, 2.4, 5.10, 5.11, 14.2_
  - [x]* 2.5 Write unit tests for the shading model
    - `packages/client/src/render-model/shading.test.ts`, examples from the design's table: the plain frame front against its side 1.44 to 1.45 and its top against its front about 1.37; an appearance unit face against a frame front 1.69 to 1.70; an emissive surface keeps its colour on every face; `applyFog` at 0 metres returns the surface colour
    - _Requirements: 2.3, 2.4, 5.10_
  - [x] 2.6 Write property test for fog
    - `packages/client/src/render-model/shading.fog.property.test.ts`, over surface colours of the new `packages/client/test/support/arb/hall-palette.ts` (`arbSurfaceColour` and `arbHallPalette`, drawn from `HALL_COLOURS` and the Health_State colours; tasks 3.3, 4.7, and 8.4 add the Rack_Looks, the `stepPalette` palettes, the Availability_Zone tints, and the Decoration colours) and distances from 0 to 200 metres
    - Re-measure the Critical Rack_Beacon band against the fog colour: where the property fails, change the fog density or the fog colour within the bounds of Requirement 5, criteria 10 and 11, record the measured figures in the comment of `shading.ts`, and ask the user where no value meets both criteria
    - **Property 10: Fog keeps colour fractions and the Critical beacon contrast**
    - **Validates: Requirements 5.10, 5.11**

- [x] 3. Add the Rack_Looks and the Resource_Categories to the client parts
  - [x] 3.1 Extend the appearance registry with Rack_Looks
    - `packages/client/src/render-model/appearances.ts`: `OverviewAppearance` gains `rackLook?: { frameTint: string }`, and `resolveRackLook(registry, rackKind)` gives the frame tint and the top-cap band (the outline and pattern of the Rack_Kind's Overview_Map cell), or the plain Rack_Look (the plain tint of `HALL_COLOURS` and the dotted outline of the plain cell) where the client part registers none (design choice 4)
    - The `same-overview-look` conflict check stays as it is; no Extension_Declaration gains an appearance identifier
    - _Requirements: 1.2, 2.9, 2.10_
  - [x] 3.2 Register the Rack_Looks of the Compute, Network, and Generic client parts
    - `packages/client/src/extensions/compute/appearances.ts`: Host_Rack `#283643` and VM_Rack `#3b313f`; `extensions/network/appearances.ts`: Network_Rack `#1f3938`; `extensions/generic/appearances.ts`: Generic_Rack `#3e3226`
    - _Requirements: 2.9, 2.11_
  - [x] 3.3 Write property test for the Rack_Look tints
    - `packages/client/src/render-model/appearances.rack-look.property.test.ts`, over the registered Rack_Looks and the plain tint, with `onScreenContrast` and `ciede2000` as oracles and the unit faces of `HALL_COLOURS`; add the Rack_Looks to `test/support/arb/hall-palette.ts`
    - **Property 4: Rack_Look tints are distinct and still meet the contrasts**
    - **Validates: Requirements 2.10, 2.11**
  - [x] 3.4 Map provider types to Resource_Categories with icons drawn for Rackwalk
    - New `packages/client/src/extensions/generic/resource-categories.ts`: the ten Resource_Categories and a map from the provider types that the AWS and Azure Production_Adapters and the Simulated_Adapter report to a category, compared without regard to letter case, with every type that the map does not name in `other`; the module restates the provider-type strings, because the client does not import `@rackwalk/extension-generic`
    - New `packages/client/src/extensions/generic/category-icons.ts`: one icon per Resource_Category as vector path data drawn for Rackwalk, with a comment that it uses no AWS or Azure architecture icon (decisions item 39); no icon is fetched at run time
    - _Requirements: 1.1, 3.6, 3.7_
  - [x] 3.5 Write property test for the Resource_Category mapping
    - `packages/client/src/extensions/generic/resource-categories.property.test.ts`, over the mapped types in random letter case and arbitrary strings
    - **Property 7: Resource_Category mapping is total**
    - **Validates: Requirements 3.6**

- [x] 4. Add Quantity_Gauges and Color_By_Modes as registrations of the client parts
  - [x] 4.1 Add the Color_By_Mode identifiers to the contract
    - `packages/contract/src/settings.ts`: `COLOR_BY_MODES` (`none`, `vm-size`, `host-cpu`, `host-memory`, `availability-zone`, `vm-cpu-activity`) and `ColorByModeId`, exported from `index.ts` (design choice 18); the settings field `colorByMode` is added by task 28.1
    - _Requirements: 4.4, 4.5_
  - [x] 4.2 Extend the appearance registry with gauges, traffic marks, and Color_By_Modes
    - `packages/client/src/render-model/appearances.ts`: `QuantityScale`, `QuantityGauge`, `EquipmentAppearance.gauges`, `ComponentAppearance.trafficMark`, `ColorByModeRegistration`, `ClientExtensionPart.colorByModes`, `ClientAppearanceRegistry.colorByModes()`, and the conflicts `unknown-color-by-mode` (an identifier outside `COLOR_BY_MODES`, or the core `none` or `availability-zone`) and `duplicate-color-by-mode`, which leave out the mode and keep the part's other registrations (design choice 6)
    - _Requirements: 1.2, 4.1, 4.2, 26.17_
  - [x] 4.3 Implement the kind-free quantity steps and the gauge layout
    - New `packages/client/src/render-model/quantity.ts`: `Step`, `stepOf(scale, value, zeroIsNoValue)` for the four `QuantityScale` kinds, `GaugeLayout`, and `layoutGauges(appearance, fields, face, activityStale)`, which lays the gauges out within the gauge area that it is given (task 7.1 reserves it); an absent, non-numeric, zero-as-no-value, or stale value gives an empty outline with a question mark
    - The module names no kind and no field
    - _Requirements: 4.1, 4.2, 4.3, 26.17, 26.18_
  - [x] 4.4 Implement the Color_By core and choose the Availability_Zone tints
    - New `packages/client/src/render-model/color-by.ts`: `stepPalette(n)` with a relative luminance that rises strictly with the step, `AVAILABILITY_ZONE_TINTS`, `ResolvedColorBy`, `resolveColorBy`, `offeredColorByModes`, and `faceColourFor`, which gives the neutral face colour to an Equipment item whose resolved appearance the mode does not list or whose field has no value; the Availability_Zone mode lives here and reads the zone of the Equipment item's Row
    - Choose at least twelve Availability_Zone tints in the face-luminance band of `HALL_COLOURS` and measure them with `ciede2000`: at least 15 between each two tints and at least 15 from each Health_State colour; record the figures in the module comment, because the design's scratch check found such a set but gives no values
    - **Depends on decisions item 49.** `offeredColorByModes` takes the set of enabled Extensions, as the design gives it. Until item 49 is confirmed, or if it is rejected, it offers every registered mode whose required feature the Capability_Set holds, whatever Extensions are enabled; once confirmed, it also leaves out the modes registered by the client part of an Extension that is not enabled
    - _Requirements: 4.4, 4.5, 4.6, 4.7, 4.8, 4.11, 4.12, 4.13_
  - [x] 4.5 Register the Compute gauges and modes and the Network traffic marks
    - `packages/client/src/extensions/compute/appearances.ts`: on `compute-vm-server` the vCPU gauge (`vcpuCount`, pips, `pips-log2` with 8 pips, 0 is no value), the memory gauge (`memoryBytes`, bar, `log2-range` from 0.5 GiB to 2 TiB in 12 steps, 0 is no value), and the activity CPU and memory gauges (`cpuUtilization`, `memoryUtilization`, bar, `percent` in steps of 10, Activity_Values); on `compute-host-server` the CPU and memory gauges (`percent` in steps of 10); and the modes `vm-size`, `host-cpu`, `host-memory`, and `vm-cpu-activity` (requiring the feature `vm-activity`) of design choice 6
    - `packages/client/src/extensions/network/appearances.ts`: the traffic mark on `network-port` and `virtual-interface` (`trafficInBitsPerSecond`, `trafficOutBitsPerSecond`, `decade`, three steps)
    - The activity fields reach the client once tasks 29 and 30 declare and read them; task 32.6 shows the activity gauges and marks only where their feature is in the Capability_Set
    - _Requirements: 4.1, 4.2, 26.17_
  - [x] 4.6 Write property test for the Quantity_Gauges
    - `packages/client/src/render-model/quantity.property.test.ts`, with the new `packages/client/test/support/arb/client-parts.ts` (`arbClientPart`: generated client parts with gauges of every `QuantityScale` kind, traffic marks, and Color_By_Modes, including identifiers outside `COLOR_BY_MODES`, core identifiers, and duplicates, together with the real Compute, Network, and Generic client parts) and generated field values, absent, non-numeric, zero, and stale cases included
    - **Property 8: Registered Quantity_Gauges map values to steps and mark missing values**
    - **Validates: Requirements 4.1, 4.2, 4.3, 26.17, 26.18**
  - [x] 4.7 Write property test for the Color_By_Modes
    - `packages/client/src/render-model/color-by.property.test.ts`, over `arbClientPart`, generated stored identifiers, sets of enabled Extensions, and Capability_Sets; add the `stepPalette` palettes and the Availability_Zone tints to `test/support/arb/hall-palette.ts`
    - The resolution case follows decisions item 49 as task 4.4 implements it
    - **Property 9: Registered Color_By_Modes read without hue, avoid the Health_State colours, and resolve safely**
    - **Validates: Requirements 4.6, 4.7, 4.8, 4.11, 4.12, 4.13**
  - [x] 4.8 Write unit tests for the registrations and the kind-free core
    - `packages/client/src/extensions/compute/appearances.test.ts` and `extensions/network/appearances.test.ts` additions: the gauges, scales, modes, and traffic marks above register without a conflict
    - A source check that `render-model/quantity.ts` and `render-model/color-by.ts` name no kind and no field of any Extension (Requirement 1, criterion 3)
    - _Requirements: 1.3, 4.1, 4.2, 26.17_

- [x] 5. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 6. Build the Rack_Frame and the recessed Equipment in the hall geometry
  - **Depends on decisions item 16** for every sub-task of tasks 6, 7, and 9 and for tasks 10.4 and 10.5: blocked until it is confirmed. If the user rejects it, stop and ask how to proceed, because Requirements 2, 3, 7, 8, and 9 rest on this geometry.
  - [x] 6.1 Add the Rack_Frame and the set-back Equipment boxes to `placeHall`
    - `packages/client/src/geometry/place-hall.ts`: `RACK_FRAME`, `RackFrame`, `RearFittings`, and the `RackPlacement` fields `frame`, `rearFittings`, `blankingSlots`, and `cableManagerLanes` (2 across, 10 deep); the Rack's `frontFace` and `rearFace` stay on the outer plane of the posts; the Rack_Slots fill the 1.80 metres between the plinth top at 0.08 metres and the top-cap bottom at 1.88 metres; each Equipment box lies between the posts with 2 millimetres at each side, 16 millimetres behind the outer plane at the front and the rear, with 4 millimetres between neighbouring slot boxes, and its `frontFace` and `rearFace` lie on its own box planes, 0.480 metres wide (design choices 3 and 11; the width table of design choice 11)
    - `GeometryOptions` gains no required field; nothing but the Rack_Beacon rises above 2.0 metres
    - `geometry/face-layout.ts` and `geometry/component-position.ts`: take the face width from the Equipment face, not from the Rack's width, where they do today
    - `geometry/re-place-hall.ts`: carry the new fields, so that `rePlaceHall` still equals `placeHall` and its existing property test passes
    - Update the sight-line comment in the header of `render-model/static-hall.ts` with the figures of decisions item 16
    - _Requirements: 1.4, 2.1, 2.2, 2.7, 2.13, 7.5_
  - [x] 6.2 Pick through the recess
    - `packages/client/src/navigation/pick.ts`: continue the ray from the Rack's face to the Equipment face plane behind it and hit an Equipment item only where that crossing lies inside its face rectangle; a crossing on a post, a side panel, the top cap, the plinth, a Blanking_Panel, or the side wall of the recess hits the Rack (Architecture, "Shared geometry when units gain depth")
    - _Requirements: 1.4, 1.5_
  - [x] 6.3 Update the tests of the old geometry and re-record the baselines
    - Run the client suite once and update the tests that fix Rack_Slots of 2.0 / N metres, a face width of 0.6 metres, Equipment faces on the Rack's plane, or the label strip on the Rack top (among them the tests of `place-hall`, `pick`, `face-panel`, `component-position`, `face-layout`, and `static-hall`)
    - Re-record `packages/client/test/support/low-equipment-baseline.json` and `component-labels-baseline.json` with `RACKWALK_RECORD_BASELINE=1`, recompute the Component_Area constants of bugfix `component-labels-and-marker-overlap` (today u from −0.081 to 0.288 metres on a VM_Server face) for the 0.480-metre face, update each baseline's description to say that hall-polish re-recorded it (decisions item 16), and check with `git diff` that only geometry-dependent entries changed; the property tests of both bugfixes keep their meaning
    - _Requirements: 1.4, 1.5_
  - [x] 6.4 Write property test for the geometry agreement
    - `packages/client/src/geometry/place-hall.agreement.property.test.ts`, over `arbDataHallLayout`, `arbGeometryOptions`, and `arbDisplayedState` of `test/support/arb/`, including Racks with empty Rack_Slots and Links across Rows
    - **Property 1: Geometry agreement when units gain depth**
    - **Validates: Requirements 1.4, 1.5, 2.2**
  - [x] 6.5 Build the draw model of the Rack_Frame, the Blanking_Panels, and the unit shades
    - `packages/client/src/render-model/static-hall.ts`: replace the opaque box of `rackBoxes` and the label strip with instances of the posts, side panels, top cap, and plinth; Blanking_Panel instances in `blankingSlots` on the front and the rear, flush with the outer plane of the posts and spanning the 0.484 metres between them; the frame tint and the top-cap band from `resolveRackLook`, with pattern features at least 50 millimetres long; `BOX_FACE_SHADES` replaced by `BASE_FACE_SHADES` of `shading.ts`
    - `render-model/face-furniture.ts`: `PLATE_COLOURS` from `HALL_COLOURS`; `render-model/equipment-instances.ts`: the two alternating unit shades by the order of the first Rack_Slots within each Rack; a Blanking_Panel carries no Status_LED, label, face marker, or shape feature
    - _Requirements: 2.1, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10_
  - [x] 6.6 Write property test for the Rack_Frame, unit, and Blanking_Panel contrasts
    - `packages/client/src/render-model/static-hall.contrast.property.test.ts`, over the Rack_Looks, the plain look, the unit faces, and generated Layouts for the Blanking_Panel placement
    - **Property 3: Rack_Frame, unit, and Blanking_Panel contrasts**
    - **Validates: Requirements 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**
  - [x] 6.7 Write unit tests for the frame and band draw model
    - New `packages/client/src/render-model/static-hall.frame.test.ts`: every Rack has two side panels, four posts, a top cap, and a plinth; the band of each registered Rack_Look takes its Overview_Map cell's outline and pattern with features of at least 50 millimetres; a Rack_Kind without a registered look gets the grey tint and the dotted band
    - _Requirements: 2.1, 2.9, 2.10_

- [x] 7. Add the Equipment shapes, the rear fittings, and the visual hierarchy
  - **Depends on decisions item 16**, as task 6
  - [x] 7.1 Describe the shape features as data and reserve them from the Component_Area
    - `packages/client/src/render-model/appearances.ts`: `EquipmentAppearance` gains its shape features as face-relative rectangles with their colours, which the face shaders of task 14.1 draw; `render-model/face-furniture.ts` reserves each feature and the gauge area of task 4.3 from the Component_Area (design choice 5)
    - The compute part: `compute-host-server` with a bezel, a handle at each side, and a row of drive-bay outlines; `compute-vm-server` as a one-slot face with a bezel, handles, and a band of vent slots, keeping the VM_Marker. The network part: `network-switch` with rows of square port outlines, keeping the Switch marker. The generic part: `generic-unit` as a flat tray with a centred badge holding the Resource_Category_Icon and the provider type label, and its disk-shelf variant with vertical drive-sled outlines beside the badge for `s3:bucket`, `ec2:volume`, `elasticfilesystem:file-system`, `Microsoft.Storage/storageAccounts`, and `Microsoft.Compute/disks`, compared without regard to letter case
    - Every feature lies within the Equipment box, so no shape needs more Rack_Slots than its Equipment_Kind's height
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.9, 3.10_
  - [x] 7.2 Write property test for the shape features
    - `packages/client/src/render-model/face-furniture.shapes.property.test.ts`, over pairs of the five appearances, the faces of generated Layouts, and Components on both faces
    - **Property 6: Equipment appearances differ by a shape feature without colour**
    - **Validates: Requirements 3.8, 3.9, 3.10**
  - [x] 7.3 Write unit tests for the Equipment appearances
    - Additions to the appearance tests of the three client parts: each appearance holds the features of Requirement 3, criteria 1 to 5; the disk-shelf variant applies to the five listed types in any letter case and to no other type
    - A source check that `faceContentOf` in `render-model/face-furniture.ts` is the one place that compares a kind name with a fixed name, for the VM_Marker (Requirement 1, criterion 3)
    - _Requirements: 1.3, 3.1, 3.2, 3.3, 3.4, 3.5_
  - [x] 7.4 Re-record the Component-dependent baseline entries
    - The reservations of task 7.1 move Components on purpose: re-record the `level-camera-components` entries of `low-equipment-baseline.json` with `RACKWALK_RECORD_BASELINE=components` and `component-labels-baseline.json` with `RACKWALK_RECORD_BASELINE=1`, recompute the Component_Area constants again where they moved, and check with `git diff` that no other entry changed
    - _Requirements: 1.5, 3.10_
  - [x] 7.5 Add the rear fittings, the bezel window, and the receding trays and masts
    - `packages/client/src/overlays/palette.ts`: the power strip, cable manager, and Status_LED bezel-window colours in `HALL_COLOURS`
    - `render-model/static-hall.ts`: power strip and cable manager instances from `rearFittings`, without lights in a Health_State colour; the Cable_Trays and masts in the tray colour of `HALL_COLOURS`
    - `render-model/equipment-instances.ts`: each Status_LED drawn in its dark bezel window
    - Re-measure the Status_LED in its bezel window against every face colour, in every Health_State, the neutral faces, and every palette of `stepPalette` and `AVAILABILITY_ZONE_TINTS`, and record the figures in the palette comment (the design's scratch check found at least 6:1)
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6_
  - [x] 7.6 Write property test for the visual hierarchy and the rear fittings
    - `packages/client/src/render-model/static-hall.hierarchy.property.test.ts`, over `arbHallPalette` with every frame tint, face colour, Color_By palette, and Health_State colour
    - **Property 12: Visual hierarchy and rear-fitting contrasts**
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.6**

- [x] 8. Add the room Decoration to the hall geometry
  - [x] 8.1 Derive the Short_Rack_Name and the Short_Row_Name
    - New `packages/client/src/render-model/short-names.ts`: `shortRackName(rackId, dataHallId)` and `shortRowName(rowId, dataHallId)`, the part after the Data_Hall identifier and its separator, or the whole identifier where it does not begin with it (glossary)
    - Unit tests in `short-names.test.ts`: `sim-private:sim-region-1/row-2/rack-12` gives `row-2/rack-12`, and an identifier of another Data_Hall is kept whole
    - _Requirements: 5.4, 9.2, 9.4, 10.14, 11.8_
  - [x] 8.2 Place the floor, walls, ceiling, door, Light_Fixtures, Cooling_Units, and signs
    - `packages/client/src/geometry/place-hall.ts`: `Decoration` and `HallGeometry.decoration` (design choice 7): floor tiles of 0.6 metres with joints; walls along the bounds; a ceiling at least 3.4 metres high; a door in the wall behind the Hall_Entrance, centred on the line of its heading; a Light_Fixture along the centre line of every front, rear, outer, and cross aisle at least 2.7 metres high; a Cooling_Unit at the outer end of each Row that holds Racks, as deep as the Row and no taller than a Rack, with the floor grown by its depth so that the end aisles keep 3.0 metres (decisions item 28); the Cold_Aisle and Hot_Aisle of each `AisleSegment.face` (design choice 12); an aisle sign above each end of each Cold_Aisle and Hot_Aisle with its lower edge at least 2.7 metres high, naming the Short_Row_Names of both Rows; and the Row sign of each outer end on its Cooling_Unit's end face
    - The Cooling_Units extend `bounds` and `obstacles`, so that `clampToWalkable` keeps the camera out of them; no Decoration stands within 1.5 metres in front of an Equipment face; `geometry/re-place-hall.ts` carries the Decoration, so that `rePlaceHall` still equals `placeHall`
    - `packages/client/src/overlays/palette.ts`: the Cold_Aisle and Hot_Aisle tints (CIELAB chroma at most 12), the wall, door, and Cooling_Unit greys, and the aisle sign plate
    - _Requirements: 1.7, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 6.1_
  - [x] 8.3 Pass picks through Decoration to the Hall_Item or the floor point
    - `packages/client/src/navigation/pick.ts`: Decoration is never hit, and a ray that meets only Decoration returns the Hall_Item or the floor point behind it; a pick on the floor of the Walkable_Area returns that floor point, which task 19.11 walks to
    - _Requirements: 1.6, 15.10_
  - [x] 8.4 Write property test for Decoration
    - `packages/client/src/geometry/place-hall.decoration.property.test.ts`, over generated Layouts and pointer rays; add the Decoration colours to `test/support/arb/hall-palette.ts`
    - **Property 2: Decoration pick-through, clearance, and difference**
    - **Validates: Requirements 1.6, 1.7, 1.8**
  - [x] 8.5 Write property test for the Cooling_Units and the tints
    - `packages/client/src/geometry/place-hall.cooling.property.test.ts`, over generated Layouts and camera moves
    - **Property 11: Cooling_Units keep the aisles, and low-chroma tints**
    - **Validates: Requirements 5.3, 5.8, 5.9, 6.1**
  - [x] 8.6 Write unit tests for the room
    - `packages/client/src/geometry/place-hall.room.test.ts`: the door lies behind the Hall_Entrance on its heading; the ceiling is at least 3.4 metres high over the whole floor; walls close the bounds; each Row with Racks has a Cooling_Unit at its outer end with the Row sign on its end face; the aisle signs hang at least 2.7 metres high and state "Cold aisle" or "Hot aisle" with both Short_Row_Names; a Light_Fixture runs along every front, rear, outer, and cross aisle
    - hall-view Properties 1 and 5 (geometry validity and the walkable clamp) still pass with the Cooling_Units
    - _Requirements: 5.1, 5.4, 5.5, 5.6, 5.7, 6.1_

- [x] 9. Route the cables in lanes and keep the beacon sight lines
  - **Depends on decisions item 16**, as task 6, because the routes run in the cable managers of the Rack_Frame
  - [x] 9.1 Route each Link in lanes chosen from its key
    - `packages/client/src/geometry/link-route.ts`: `laneOf(linkKey, lanesAcross, layers)` from a hash of the key, `TRAY_LANES_ACROSS` 30, `TRAY_LAYERS` 3, `CABLE_MANAGER_LANES_ACROSS` 2, `CABLE_MANAGER_LAYERS` 10; `routeLink` runs from each Component along its Equipment face to the nearer side of the Rack, across the post into the channel, up the vertical cable manager in its lane, across the top cap, and up within the Cable_Tray's width into the tray, where it keeps its tray lane (design choice 9)
    - **Decisions item 51:** the run across the top cap and the rise below the tray follow option A as proposed; if the user chooses another option, change this task before it runs
    - _Requirements: 8.1, 8.2, 8.3, 8.4_
  - [x] 9.2 Write property test for the cable lanes
    - `packages/client/src/geometry/link-route.lanes.property.test.ts`, with the new `arbLinkKey` and `arbLinkSet` in `test/support/arb/links.ts`, Links within one Row and across Rows
    - **Property 13: Cable lanes are keyed, stable, and contained**
    - **Validates: Requirements 8.1, 8.2, 8.3, 8.4**
  - [x] 9.3 Vary the brightness of each Link
    - `packages/client/src/render-model/link-instances.ts`: a brightness factor in [0.85, 1.15] from a hash of the Link's key, applied with the hue kept, in every draw style
    - **Depends on decisions item 4.** Until it is confirmed, or if it is rejected, the factor is 1 for every Link, and Property 14 checks only that
    - _Requirements: 8.5, 8.11_
  - [x] 9.4 Write property test for the Link brightness
    - `packages/client/src/render-model/link-instances.brightness.property.test.ts`, over `arbLinkKey` and the four Health_States
    - **Property 14: Link brightness stays within its Health_State colour**
    - **Validates: Requirements 8.5**
  - [x] 9.5 Give Network_Cables their width and tier cue, and dashes of at least 3 pixels
    - `packages/client/src/render-model/appearances.ts`: `LinkAppearance` gains a width by a numeric field and a tier cue by the Equipment appearances at the two ends, both kind-free; `extensions/network/appearances.ts`: `network-cable` takes its width from `speedMbps` (4, 6, 8, and 10 millimetres at the thresholds of Requirement 8, criterion 7, 6 millimetres without a speed, never under `LINK_MIN_PIXEL_WIDTH`) and the tier cue on cables between two `network-switch` items, drawn as short sleeve bands every 0.5 metres that differ from every Health_State pattern, the down dash, and the highlight rails
    - `render-model/link-instances.ts`: resolve the width and the tier cue per Link
    - **Depends on decisions item 3** for the dashes: once confirmed, scale each Link pattern in proportion so that every dash and gap is at least 3 pixels at the Link's distance; until then the patterns stay in metres as today
    - _Requirements: 8.7, 8.8, 8.9, 8.10_
  - [x] 9.6 Write property test for the Network_Cable width, tier cue, and dash length
    - `packages/client/src/render-model/link-instances.network.property.test.ts`, over generated Network_Cables with and without `speedMbps`, between Switch_Equipment and other Equipment, at generated distances; the dash-length case waits for decisions item 3, as task 9.5
    - **Property 15: Network_Cable width, tier cue, and dash length**
    - **Validates: Requirements 8.7, 8.8, 8.10**
  - [x] 9.7 Write unit tests for the tier cue
    - `packages/client/src/render-model/link-instances.test.ts` additions: for each Health_State, dashed and solid, and each highlight, a cable with the tier cue is drawn differently from one without it, and the tier cue differs from every Health_State pattern, the down dash, and every highlight pattern
    - _Requirements: 8.9_
  - [x] 9.8 Count the rises and the Decoration as possible blockers of the beacon sight lines
    - `packages/client/src/geometry/beacons.ts`: the sight-line check takes, beside the Rack boxes, masts, and Cable_Trays, the rises of the Links from the top caps into the trays (decisions item 51) and the Decoration of task 8.2 as blockers; the existing hall-view Property 2 test passes with the new blocker set
    - _Requirements: 2.13, 5.13_
  - [x] 9.9 Write property test for the beacon sight lines
    - `packages/client/src/geometry/beacons.rises.property.test.ts`, over generated Layouts, sets of Links, and geometry options
    - Where a Layout fails because a rise hides a light band, narrow the rises (design choice 9) and run again; where narrowing does not help, stop and ask the user, as decisions item 51 states
    - **Property 5: Beacon sight lines hold with the new Rack geometry**
    - **Validates: Requirements 2.13**
  - [x] 9.10 Write the sight-line test for the Decoration
    - `packages/client/src/geometry/beacons.decoration.test.ts`, over the example halls and generated Layouts: the ceiling, walls, door, aisle signs, Light_Fixtures, and Cooling_Units block no sight line of Requirement 2, criterion 13
    - The design gives no property for Requirement 5, criterion 13, so this test proves it and is required
    - _Requirements: 5.13_

- [x] 10. Implement the text, sign, and size laws
  - [x] 10.1 Implement the size laws
    - New `packages/client/src/render-model/text-size.ts`: the label opacity by em height on screen (full from 7 pixels, fading to 0 from 7 to 4, left out under 4), the Status_LED and VM_Marker minimum of 2 pixels, the Health_State icon beside a Status_LED (at least 6 pixels where the Equipment item is at least 6 pixels tall, its height from 4 to 6, left out under 4), the Rack_Beacon icon of at least 10 pixels, the Rack_Slot number at 60 percent of the slot height and at most 20 millimetres, and the gauge outline of at least 2 pixels under an active quantity mode; pixel sizes take the field of view as an input, so that the zoom of task 19.9 applies (Requirement 15, criterion 8)
    - **Depends on decisions item 3** for the fade, the leave-out, and the icon rule beside Status_LEDs: the functions are pure and tested now, and task 14.2 applies them only once item 3 is confirmed
    - _Requirements: 2.12, 4.9, 9.5, 9.6, 9.7, 9.8_
  - [x] 10.2 Write property test for the size laws
    - `packages/client/src/render-model/text-size.property.test.ts`, over em heights, world sizes, distances, and fields of view
    - **Property 16: Text and icon sizes follow the fade and minimum laws**
    - **Validates: Requirements 2.12, 4.9, 9.5, 9.6, 9.7, 9.8**
  - [x] 10.3 Add the bundled font and its metrics table
    - `packages/client/package.json`: `@fontsource/ibm-plex-sans` under `dependencies` (its `LICENSE` states the SIL Open Font License 1.1; check the version with `npm view`) and `opentype.js` under `devDependencies`; run `npm install` once, so that `package-lock.json` records them
    - New `packages/client/test/support/generate-font-metrics.ts`, run once with `node`, which reads the Latin Bold woff2 of the package with `opentype.js` and writes the advance widths and kerning pairs of the atlas charset to the committed `packages/client/src/render-model/font-metrics.ts`, with the larger of the kerned and unkerned width (design choice 10)
    - _Requirements: 9.1, 9.3_
  - [x] 10.4 Lay out the Rack labels, the Row signs, and the Rack_Slot numbers
    - `packages/client/src/render-model/static-hall.ts`: the Rack label on the front and rear faces of the top cap, the name in bold at 56 millimetres and the Rack_Kind's name at 32 millimetres below it, within the top-cap label width of 0.560 metres; each Row sign on a plate at least 1.0 metre wide with its name at 150 millimetres and the Availability_Zone line at 80 millimetres; the Rack_Slot numbers on the front and rear posts at the viewer's left of each face; while the Availability_Zone mode is active, the zone's name, or the statement of hall-view Requirement 1, criterion 3, on each top cap
    - **Depends on decisions item 16** for the label in the top cap, as task 6, **and on decisions items 1 and 2.** Once item 1 is confirmed, the Rack label shows the Short_Rack_Name; until then, or if it is rejected, it shows the full Rack identifier and the Rack_Kind with today's fit. Once item 2 is confirmed, the Row sign shows the Short_Row_Name; until then, or if it is rejected, the full Row identifier
    - _Requirements: 2.12, 4.10, 9.2, 9.4_
  - [x] 10.5 Write property test for the Short_Rack_Name fit
    - `packages/client/src/render-model/short-names.fit.property.test.ts`, over Rack identifiers at Row and Rack positions up to 999 in generated Data_Halls, measured with `font-metrics.ts` against the top-cap label width of `RACK_FRAME`; it waits for decisions items 1 and 16, because Requirement 9, criterion 3 is a criterion that item 1 names
    - **Property 17: Short_Rack_Name fits the top cap**
    - **Validates: Requirements 9.3**
  - [x] 10.6 Add the label colours and the new highlight styles
    - `packages/client/src/render-model/highlight-instances.ts`: styles for the Hover_Outline, the Focus_Outline, the See_Through_Outline (a dashed line of half the outline width), and the Change_Pulse (white or grey), each with an outline width or pattern that differs from the others and from the Selected_Item and Association_Highlight styles without colour
    - `packages/client/src/overlays/palette.ts`: the text colours of the Rack labels, Row signs, aisle signs, Rack_Slot numbers, and face labels over the hall surfaces
    - The See_Through_Outline style is used only once decisions item 7 is confirmed (task 15.2); if it is rejected, remove the style and its Property 18 case
    - _Requirements: 9.11, 10.3, 10.4, 13.10, 16.2_
  - [x] 10.7 Write property test for the label and outline contrasts
    - `packages/client/src/render-model/highlight-instances.contrast.property.test.ts`, over every label colour and the surface behind it, and every outline style against the faces and Rack_Frames around it, with `onScreenContrast` as the oracle
    - **Property 18: Every label meets the label contrast**
    - **Validates: Requirements 9.11, 10.3, 13.10**
  - [x] 10.8 Write unit tests for the labels, signs, and styles
    - `packages/client/src/render-model/static-hall.labels.test.ts`: the em heights and positions of the Rack label, the Row sign, and the Rack_Slot numbers; the zone name on the top caps in the Availability_Zone mode
    - `packages/client/src/render-model/highlight-instances.test.ts` additions: the Hover_Outline, Focus_Outline, Selected_Item highlight, See_Through_Outline, Change_Pulse, and each Association_Highlight differ by shape, pattern, or width
    - _Requirements: 2.12, 4.10, 9.2, 9.4, 10.4_

- [x] 11. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 12. Bundle the font and build the mipmapped glyph atlases
  - [x] 12.1 Load the bundled font before the glyph atlas
    - New `packages/client/src/renderer/fonts.ts`: the Latin woff2 files of IBM Plex Sans Regular 400, Medium 500, and Bold 700 of `@fontsource/ibm-plex-sans`, imported as Vite asset URLs, so that the browser fetches them from the Rackwalk_Backend's origin only; one `FontFace` per weight, added to `document.fonts`
    - `packages/client/src/app/bootstrap-three.ts` (or the bootstrap step that builds the atlas today): await `load()` of all three weights before `buildGlyphAtlas`; where a weight fails to load, build with `system-ui, sans-serif`, record the failure once in the client log, and open the hall (design choice 10; Error Handling)
    - `packages/client/src/overlays/styles.ts`: the Overlay_Panels use the same family through `@font-face` rules on the same asset URLs
    - _Requirements: 1.1, 9.1_
  - [x] 12.2 Build two atlases with four mip levels
    - `packages/client/src/renderer/glyph-atlas.ts`: one atlas for Medium and one for Bold, each one texture with its own `TextQuads` mesh; glyph cells on an 8-texel grid, rounded up to multiples of 8 texels, with `ATLAS_PADDING` 8; levels 0 to 3 built as 2 × 2 box filters and uploaded through `DataTexture.mipmaps` with `LinearMipmapLinearFilter`; the `fwidth` smoothing of the fragment shader stays
    - Update `packages/client/test/support/glyph-atlas.ts` and the glyph tests so that they pass
    - _Requirements: 9.1, 9.9_
  - [x] 12.3 Write unit tests for the font loading and the bundled assets
    - `packages/client/src/renderer/fonts.test.ts` with a fake `FontFace` and `document.fonts`: the atlas is built only after all three weights have loaded, and a failed weight gives the fallback stack and one log entry
    - `packages/client/test/page-markup.test.ts` additions: `index.html`, `overlays/styles.ts`, and the font module name no URL of another origin
    - _Requirements: 1.1, 9.1_
  - [x]* 12.4 Write unit tests for the atlas packer
    - `packages/client/src/renderer/glyph-atlas.test.ts` additions: no texel of levels 1 to 3 covers two glyph cells, and each level is the box filter of the level above
    - _Requirements: 9.9_

- [x] 13. Draw the static hall, the room, and the light
  - [x] 13.1 Draw the Rack_Frames, Blanking_Panels, bands, labels, numbers, and rear fittings
    - `packages/client/src/renderer/static-hall.ts`: instanced meshes for the frame parts, the Blanking_Panels, the top-cap bands, the power strips and cable managers, and the Cable_Trays and masts, from the draw model of tasks 6.5, 7.5, and 10.4, with `BASE_FACE_SHADES` in the shader; the Rack labels, Row signs, and Rack_Slot numbers as text quads of the Bold and Medium atlases
    - The opaque Rack box and the label strip of today are removed
    - The Rack label and the Row sign show what task 10.4 lays out under decisions items 1 and 2
    - _Requirements: 2.1, 2.7, 2.9, 2.10, 2.12, 4.10, 7.1, 7.5, 9.2, 9.4_
  - [x] 13.2 Draw the Decoration
    - New `packages/client/src/renderer/decoration-layer.ts`, added to `renderer/hall-renderer.ts`: instanced floor tiles with joints drawn from their coverage of each pixel, the perforation of Cold_Aisle tiles, the Cold_Aisle and Hot_Aisle tints, the walls, the ceiling, the door, the Light_Fixtures in an emissive material without face shades, the Cooling_Units, and the aisle signs and Row signs as text quads; nothing of this layer takes a pick, a tooltip, a highlight, or focus
    - _Requirements: 1.6, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 6.1, 9.9_
  - [x] 13.3 Add the light, the shadows, the glow, and the fog
    - New `packages/client/src/renderer/lighting.ts`: the `LIGHTING` uniform block and the fragment-shader terms for the pools of light below each Light_Fixture, the floor sheen, the contact shadows at the Rack and Cooling_Unit footprints, the shadow bands along the top and bottom edges of each Equipment face, and the glow around lit Status_LEDs and light bands, which is off in the unlit half of a Critical blink; no shadow map and no second draw of the Racks or the Equipment (design choice 8)
    - The fog of `applyFog` in every material, at half strength for the Status_LEDs, the light bands, and their glow; `renderer/hall-renderer.ts` uses the fog colour as the clear colour
    - The floor, decoration, static-hall, and equipment materials share the block
    - _Requirements: 5.10, 5.11, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8_
  - [x] 13.4 Write unit tests for the lighting set-up
    - `packages/client/src/renderer/lighting.test.ts` and `decoration-layer.test.ts`: the renderer's shadow map stays off; each Rack and Equipment mesh is drawn once per frame; the glow term is 0 for a Critical light in the unlit half of its blink; the Decoration meshes take no pick
    - _Requirements: 1.6, 6.6, 6.8_

- [x] 14. Draw the Equipment faces and the Links, and apply the Reduced_Detail_Mode
  - [x] 14.1 Draw the shape features in the face shaders
    - `packages/client/src/extensions/compute/three-appearances.ts`, `extensions/network/three-appearances.ts`, and `extensions/generic/three-appearances.ts`: the bezel, handles, drive-bay outlines, vent slots, port outlines, badge with the Resource_Category_Icon (from the path data of task 3.4, rasterized in the browser when the part's materials are built), and drive sleds, from the feature data of task 7.1; every pattern, including the bevels, hatch bands, dot grids, and port rows of today, is evaluated from its coverage of each pixel instead of a hard threshold
    - A Reduced_Detail branch leaves out the vent slots, drive bays, port outlines, and drive sleds and keeps the bezel, handles, badge, Status_LED, face markers, and Quantity_Gauges
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.7, 3.11, 9.9_
  - [x] 14.2 Draw the gauges, the Color_By faces, the dimming, and the size laws on the Equipment
    - `packages/client/src/renderer/equipment-layer.ts` and `render-model/equipment-instances.ts`: the Quantity_Gauges as extra instances of the existing meshes from `layoutGauges`; the plate instance colour from `faceColourFor` while the Status_LEDs and Rack_Beacons keep their Health_State colours; a per-instance dim factor attribute at 1, which task 20.6 sets; the Status_LED and VM_Marker at least 2 pixels and the Rack_Beacon icon at least 10 pixels
    - **Depends on decisions item 3** for the label fade and leave-out and the icon rule beside Status_LEDs: apply them once item 3 is confirmed; until then every label and icon is drawn at every distance
    - The Color_By mode is a render setting; task 32.3 sets it from the stored mode
    - _Requirements: 4.6, 4.7, 4.9, 9.5, 9.6, 9.7, 9.8_
  - [x] 14.3 Draw the Links in their lanes, with brightness, shading, width, and tier cue
    - `packages/client/src/renderer/link-layer.ts` and `render-model/link-instances.ts`: the routes of task 9.1, the brightness of task 9.3, the shading across each Link at least 3 pixels wide with the edge luminance at 55 to 80 percent of the centre, the widths and tier cue of task 9.5, and the dash length of task 9.5 under decisions item 3
    - While the Reduced_Detail_Mode is active, each Link is a simple line along the same route with its brightness and Health_State pattern, without the shading, the width, and the tier cue
    - _Requirements: 8.5, 8.6, 8.7, 8.8, 8.10, 8.11_
  - [x] 14.4 Apply the Reduced_Detail_Mode table
    - `packages/client/src/renderer/hall-renderer.ts` and the layers: each row of the table of Requirement 27 as a render setting: the `LIGHTING` block at 0 and the Light_Fixtures as unlit strips; the Rack_Slot numbers, the Cold_Aisle perforation, and the power strips and cable managers left out; the face-shader branch of task 14.1; and the Link style of task 14.3; every other effect kept (design choice 27)
    - Give each table row a bench-only switch in `RenderSettings`, as `cullDisabled` is today, which task 34.2 turns off one row at a time
    - _Requirements: 3.11, 6.9, 7.7, 8.11, 27.6_
  - [x] 14.5 Write unit tests for the Reduced_Detail_Mode table
    - `packages/client/src/renderer/reduced-detail.test.ts`: with the mode on, each effect of the table is left out, drawn as unlit strips, drawn as simple lines, or kept, as its row states; with the mode off, every effect is drawn
    - _Requirements: 3.11, 6.9, 7.7, 8.11, 27.6_

- [x] 15. Show hover, focus, see-through outlines, and changes
  - [x] 15.1 Draw the Hover_Outline and the Focus_Outline
    - `packages/client/src/render-model/highlight-instances.ts` and `renderer/highlight-layer.ts`: instances of the Hover_Outline on the Equipment face, Component, or Link under the pointer, and of the Focus_Outline on the one with keyboard focus, in the styles of task 10.6
    - `packages/client/src/input/input-controller.ts`: the hovered and focused targets that hall-view already reports for the tooltip also set these outlines, drawn in the next frame
    - _Requirements: 10.1, 10.2, 10.3, 10.4_
  - [x] 15.2 Draw the See_Through_Outline
    - **Depends on decisions item 7:** blocked until it is confirmed; until then, or if it is rejected, the highlights stay depth tested as today
    - `packages/client/src/renderer/highlight-layer.ts`: a second pass of the existing highlight instance buffers after every opaque layer, with `GreaterDepth` and depth writes off, in the See_Through_Outline style, for the Selected_Item, each Associated_Item, and each member of the Selected_Group_Entity; one more instanced draw per highlight style (design choice 13)
    - _Requirements: 13.9, 13.10_
  - [x] 15.3 Choose the Change_Pulse targets
    - New `packages/client/src/render-model/change-pulse.ts`: `pulseTargets(changed, geometry, camera, max)` gives the Equipment items whose Health_State or Power_State the change set names, or, above 200 of them, the 200 nearest the camera that the camera's view can show, using the draw-set visibility of hall-view
    - _Requirements: 16.1, 16.4_
  - [x] 15.4 Write property test for the Change_Pulse targets
    - `packages/client/src/render-model/change-pulse.property.test.ts`, over `arbDisplayedState`, generated change sets of up to 1,000 Equipment items, and `arbCamera`
    - **Property 26: Change_Pulse targets are the nearest visible changed Equipment**
    - **Validates: Requirements 16.2, 16.4**
  - [x] 15.5 Draw the Change_Pulse and mark the changes on the Overview_Map and the Health_Summary
    - `packages/client/src/renderer/highlight-layer.ts`: the Change_Pulse on each target's faces, an outline in white or grey that grows from the face's edge and fades over 1.5 seconds, or, under reduced motion, a static outline in its style for 3 seconds; no pulse for the Layout and state that a Data_Hall's opening or a reconnection loads
    - `packages/client/src/overlays/overview-map-model.ts`: above 200 changes, each Rack that holds a changed Equipment item is marked for 3 seconds; `overlays/HealthSummary.tsx`: each changed count is marked for 3 seconds with a mark that does not rely on colour
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7_
  - [x] 15.6 Write unit tests for the outlines and the change feedback
    - `packages/client/src/renderer/highlight-layer.test.ts` and `overlays/HealthSummary.test.ts` additions: a hover sets the Hover_Outline in the next frame, the focused target has the Focus_Outline, a load or reconnection pulses nothing, reduced motion gives the static outline for 3 seconds, the Overview_Map marks above 200 changes, and the Health_Summary marks a changed count
    - _Requirements: 10.1, 10.2, 16.1, 16.3, 16.4, 16.5, 16.6_

- [x] 16. Draw frames only when needed
  - **Depends on decisions items 6 and 48** for every sub-task: blocked until both are confirmed; until then the Hall_Renderer keeps drawing every frame, and `FpsMonitor` counts every second as today
  - [x] 16.1 Implement the frame-need accumulator
    - New `packages/client/src/perf/frame-need.ts`: `Animation`, `Refresh`, and `FrameNeed` with `markDirty`, `setAnimating`, `refresh(blinkPhaseChanged)`, and `tookFrame`, which wants a frame when the dirty flag is set, an animation of Requirement 21, criterion 4 runs, or a blink phase changed, and reports continuous drawing while an animation runs or the flag was set at this refresh and the one before (Architecture, "The frame loop becomes on-demand")
    - _Requirements: 21.1, 21.2, 21.3, 21.4_
  - [x] 16.2 Implement the detector feed
    - New `packages/client/src/perf/detector-feed.ts`: `DetectorFeed` wraps `FpsMonitor`, combines the hidden tab and the absence of continuous drawing into one hidden state (`hide` when the first cause begins, `show` only when both have ended), and feeds `frame` only for a frame drawn at a continuous refresh in a visible tab; `perf/fps-trigger.ts` stays unchanged
    - _Requirements: 21.5, 21.6_
  - [x] 16.3 Write property test for drawing on demand
    - `packages/client/src/perf/frame-need.property.test.ts`, with the new `packages/client/test/support/arb/frame-events.ts` (`arbFrameEvents`: timestamped refreshes, input changes, starts and ends of each `Animation`, blink phases, tab visibility changes, and frame durations) and `fpsTrigger` over the continuous frames as the reference
    - **Property 30: On-demand drawing never starves the blink nor the idle view**
    - **Validates: Requirements 21.1, 21.2, 21.3, 21.4, 21.5, 21.6**
  - [x] 16.4 Make the frame loop of the Hall_Renderer draw on demand
    - `packages/client/src/renderer/hall-renderer.ts`: one `FrameNeed` and one `DetectorFeed`; each `#tick` asks for the refresh, draws only a wanted frame, feeds the detector, and requests the next animation frame while the tab is visible; the `visibilitychange` handler hands the tab's state to the `DetectorFeed` and keeps calling `FrameClock.hide` and `show`
    - Mark the frame dirty from the Navigation_Controller (a pose change, entering or leaving the Overhead_View), `HallSync` (each change set), the highlight, hover, and focus signals, the settings signals, the resize observer, and the start and end of every animation, and report the Critical blink phase
    - `bench/bench-mode.ts` keeps measuring, because the Benchmark_Walk moves the camera at every refresh
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.5_
  - [x] 16.5 Write unit tests for the on-demand loop
    - `packages/client/src/renderer/hall-renderer.frame-loop.test.ts` with a fake `requestAnimationFrame` and clock: an idle view draws nothing; a Critical blink draws 2 frames per second; a change set draws at the next refresh; a walk draws at every refresh; an idle period of 10 seconds followed by one frame does not offer the Reduced_Detail_Mode
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.5_

- [x] 17. Write the browser pixel read-back tests
  - [x] 17.1 Check the shading fidelity and the light
    - New `packages/client/test/browser/hall-shading.browser.ts`, run by `vitest.browser.config.ts`: draw a small fixed hall and read back canvas pixels; the fragment shaders give the On_Screen_Color of `onScreenColour` for a sample of frame, unit, Blanking_Panel, floor, tray, and emissive surfaces within one 8-bit step under Base_Lighting; the pool contrast, its gradient of at most 2 percent per centimetre, the contact shadow, the shadow bands between units, the glow, and the sheen meet Requirement 6, criteria 2 to 5 and 7
    - _Requirements: 6.2, 6.3, 6.4, 6.5, 6.7_
  - [x] 17.2 Check the Link shading, the pattern coverage, and the steadiness
    - New `packages/client/test/browser/hall-patterns.browser.ts`: the edge luminance of a Link of at least 3 pixels lies at 55 to 80 percent of its centre; a face pattern and the tile joints narrower than a pixel show as their average colour; a camera move of less than one pixel changes the pixels of a label, a face pattern, a Link pattern, and a tile joint by at most 10 percent of the luminance difference of the item's two colours
    - _Requirements: 8.6, 9.9, 9.10_
  - [x] 17.3 Check the glyph mip levels and the font metrics
    - New `packages/client/test/browser/glyph-atlas.browser.ts`: labels drawn from mip levels 1 to 3 show no ink of neighbouring glyphs, and the widths of `render-model/font-metrics.ts` match `measureText` with the loaded IBM Plex Sans Bold within 0.5 percent
    - _Requirements: 9.1, 9.3, 9.9_
  - [x] 17.4 Check the See_Through_Outline
    - **Depends on decisions item 7**, as task 15.2
    - New `packages/client/test/browser/see-through.browser.ts`: the outline is drawn on the hidden part of a highlighted Link behind a Rack and not on its visible part
    - _Requirements: 13.9, 13.10_

- [x] 18. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, then `npm run test:browser --workspace=@rackwalk/client` once. Ensure all tests pass, ask the user if questions arise.

- [x] 19. Add the new ways to move
  - [x] 19.1 Find the shortest walkable path
    - New `packages/client/src/navigation/floor-guide.ts`: `floorGuide(geometry, from, panelPose)`, the shortest path in the Walkable_Area over the aisle rectangles of `place-hall.ts`, with every point walkable (`isWalkable`, `clampToWalkable`); the camera moves of tasks 19.3 and 19.11 and the Floor_Guide of task 20.3 use it
    - _Requirements: 10.5, 13.7, 13.8, 15.10_
  - [x] 19.2 Write property test for the Floor_Guide
    - `packages/client/src/navigation/floor-guide.property.test.ts`, over generated Layouts, camera positions, and Selected_Items, with a grid search over the Walkable_Area as the reference length
    - **Property 22: The Floor_Guide is the shortest walkable path**
    - **Validates: Requirements 13.8**
  - [x] 19.3 Ease the animated camera moves along a walkable path
    - `packages/client/src/navigation/navigation-controller.ts`: each animated move while the Overhead_View is inactive follows the path of `floorGuide`, eases in and out, and lasts 0.4 seconds plus 1 second for each 15 metres, at most 1 second; the straight, clamped line of `movePose` is no longer used for these moves; under reduced motion each move is at once
    - _Requirements: 10.5, 15.13_
  - [x] 19.4 Write property test for the camera moves
    - `packages/client/src/navigation/navigation-controller.ease.property.test.ts`, over generated Layouts and pairs of walkable poses with a fake clock
    - **Property 19: Animated camera moves ease within the Walkable_Area**
    - **Validates: Requirements 10.5**
  - [x] 19.5 Add the Keyboard_Help key
    - `packages/client/src/input/key-map.ts`: the `?` key opens the Keyboard_Help and moves keyboard focus to it while the Hall_View has keyboard focus; the Keyboard_Help lists it from the same table
    - The defaults of the other new keys are listed in the Overview; each later task adds its own binding
    - _Requirements: 10.17, 15.15_
  - [x] 19.6 Write property test for the key map
    - `packages/client/src/input/key-map.conflicts.property.test.ts`, over every binding of `keyBindings` for generated Focus_Switch_Keys and generated key events, Shift included; tasks 19.7 to 32.8 re-run it as they add keys
    - **Property 24: No two commands share a key event**
    - **Validates: Requirements 15.16**
  - [x] 19.7 Keep the Viewpoint_History and return with Back
    - New `packages/client/src/navigation/viewpoint-history.ts`: a stack of the 20 most recent poses; `navigation-controller.ts` records the pose before each move of Requirement 15, criterion 11 (a Go_To_Control, a search result, the Next_Issue_Control, an Off_Screen_Cue, the Rear_Panel control, the Overview_Map, a click on the floor, the Overhead_View, and a View_Link), and Back (the `Backspace` key and a Back control) returns to the most recent one and removes it
    - _Requirements: 15.11, 15.12, 15.15_
  - [x] 19.8 Write property test for the Viewpoint_History
    - `packages/client/src/navigation/viewpoint-history.property.test.ts`, over generated sequences of recorded moves and Back presses
    - **Property 25: Viewpoint_History is a bounded stack**
    - **Validates: Requirements 15.11, 15.12**
  - [x] 19.9 Zoom with a held key and the wheel
    - `packages/client/src/navigation/navigation-controller.ts`, `renderer/camera.ts`, and `input/input-controller.ts`: holding `z` narrows the vertical field of view to one third, and each 100 pixels of vertical scroll without Control narrows or widens it by 10 percent within one third and the full field of view, with lines and pages converted as hall-view design choice 12 converts them; the zoomed field of view applies to the draw set, to picking, and to the pixel sizes of `text-size.ts`; under reduced motion the field of view changes in steps; a zoom change is a camera animation of the frame need where task 16 is built
    - **Depends on decisions item 11** for the base: the field of view of the Rackwalk_Settings once item 11 is confirmed and task 28.1 adds it, and the fixed 60 degrees until then
    - _Requirements: 15.6, 15.7, 15.8, 15.14, 15.15_
  - [x] 19.10 Run with Shift
    - **Depends on decisions item 9:** blocked until it is confirmed
    - `packages/client/src/navigation/navigation-controller.ts` and `input/input-controller.ts`: while Shift is held with a movement key, the camera moves at 3 times the walking speed, at most 8 metres per second; the Keyboard_Help lists it
    - _Requirements: 15.9, 15.15_
  - [x] 19.11 Walk to a clicked floor point
    - `packages/client/src/input/input-controller.ts` and `navigation/navigation-controller.ts`: a primary click on a floor point of the Walkable_Area under which no Hall_Item lies (the floor point of task 8.3) moves the camera there along the path of `floorGuide`, recorded in the Viewpoint_History; the Keyboard_Help names the Overview_Map's keyboard cursor as its keyboard form
    - _Requirements: 15.10, 15.11, 15.15_
  - [x] 19.12 Add the Overhead_View
    - **Depends on decisions item 5:** blocked until it is confirmed
    - `packages/client/src/navigation/navigation-controller.ts`, `input/key-map.ts` (`o`), and `input/input-controller.ts`: entering raises the camera to 12 metres pitched 60 degrees down toward the floor point it faced; the movement keys pan at 4 times the walking speed within the walls, the turn keys turn, and the look keys set the height from 6 to 30 metres; leaving puts the camera at eye height, level, at the walkable point nearest the floor point below the centre of the view, with the heading kept; pointer selection, tooltips, and the Association_Panel keep working, and no panel enters Interactive_Mode
    - `packages/client/src/renderer/decoration-layer.ts`: while the Overhead_View is active, the ceiling and Light_Fixture meshes are not drawn, and the pools and the sheen stay (design choice 7)
    - _Requirements: 5.12, 15.1, 15.2, 15.3, 15.4, 15.5, 15.15_
  - [x] 19.13 Write unit tests for the movement additions
    - `packages/client/src/navigation/navigation-controller.test.ts` and `input/input-controller.test.ts` additions with a fake clock: the zoom applies to picking and the draw set; reduced motion moves at once and zooms in steps; a floor click walks to the point; Back returns; where tasks 19.10 and 19.12 are built, the run speed cap and the Overhead_View heights, clamp, exit point, and hidden ceiling
    - _Requirements: 5.12, 15.1, 15.3, 15.4, 15.6, 15.8, 15.9, 15.10, 15.13, 15.14_

- [x] 20. Find what is out of view, and filter
  - [x] 20.1 Compute the Off_Screen_Cues
    - New `packages/client/src/navigation/off-screen.ts`: `offScreenCues(state, geometry, camera, selection, associations)` for the Selected_Item outside the field of view (its name and distance), the Associated_Items and group members by 45-degree sector with their count, and the Critical Equipment by 45-degree sector with their count, at most 9 cues (design choice 14)
    - _Requirements: 13.1, 13.2, 13.3, 13.4_
  - [x] 20.2 Write property test for the Off_Screen_Cues
    - `packages/client/src/navigation/off-screen.property.test.ts`, over `arbDisplayedState`, `arbCamera`, and generated selections, against a reference over the camera's field of view
    - **Property 21: Off_Screen_Cues are the out-of-view items of interest**
    - **Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.6**
  - [x] 20.3 Show the Off_Screen_Cues and draw the Floor_Guide
    - New `packages/client/src/overlays/OffScreenCues.tsx`: each cue at the edge of the Hall_View toward its items, clear of the controls of the Overlay_Panels, the Critical cues in a style that differs without colour; activating a cue moves the camera to face its nearest item as the Go_To_Control does; no animation under reduced motion
    - New `packages/client/src/renderer/floor-guide-layer.ts`: instanced floor marks along `floorGuide` from the camera to the panel pose of the Selected_Item while the camera is more than 3 metres from that pose, updated within 250 milliseconds of each camera move, without animation under reduced motion
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.7, 13.11_
  - [x] 20.4 Implement the Filter match
    - New `packages/client/src/selection/filter.ts`: `Filter` (Equipment_Kind, Health_State, Power_State, Availability_Zone, provider type, and tags), `filterMatches`, `dimmedItems`, and `filterActive`; an Equipment item matches when it matches at least one chosen value of every group with a chosen value; the tag group reads the `tags` field of Generic_Resources, Hosts, and VMs, which task 25 adds to Hosts and VMs
    - _Requirements: 14.1, 14.4_
  - [x] 20.5 Write property test for the Filter
    - `packages/client/src/selection/filter.property.test.ts`, over `arbDisplayedState`, generated Filters, and every colour that a Dimmed_Item draws with `dimFactor` (decisions item 52, as task 2.4 implements it)
    - **Property 23: The Filter dims exactly the non-matching Equipment**
    - **Validates: Requirements 14.1, 14.2, 14.4, 14.5**
  - [x] 20.6 Dim the non-matching Equipment and show the Filter
    - `renderer/equipment-layer.ts`, `renderer/component-layer.ts`, `renderer/link-layer.ts`, and `renderer/static-hall.ts`: the dim factor of `dimFactor` for each Dimmed_Item, its Status_LEDs and Components, each Link whose two Components both belong to Dimmed_Items, and the Rack_Beacon of each Rack without a matching item; matching items unchanged
    - New `packages/client/src/overlays/FilterPanel.tsx` with the `i` key; beside the Health_Summary, that a Filter is active, the count of matching items, and a clear control; `overlays/overview-map-model.ts` marks each Rack with a matching item in a pattern of its own; `app/store.ts` re-applies the Filter to the items of each change set and clears it when another Data_Hall opens
    - Dimmed_Items stay selectable by pointer, keyboard, and search, and Tab and the Next_Issue_Control keep their order
    - _Requirements: 14.2, 14.3, 14.5, 14.6, 14.7, 14.8, 14.9_
  - [x] 20.7 Write unit and DOM tests for the cues and the Filter
    - `packages/client/src/overlays/OffScreenCues.test.ts` (happy-dom): activating a cue faces its nearest item; cues stay clear of the controls. `overlays/FilterPanel.test.ts` (happy-dom) and `app/store.test.ts` additions: the indicator and count, a dimmed item selected by pointer, keyboard, and search, the Overview_Map marks, the Filter applied at a change set, and cleared on opening another Data_Hall
    - _Requirements: 13.4, 13.5, 14.3, 14.5, 14.6, 14.7, 14.8, 14.9_

- [x] 21. Arrange the Overlay_Panels and the start, loading, arrival, and position states
  - [x] 21.1 Pin what is used every minute and fold the rest
    - `packages/client/src/app/Shell.tsx`, `packages/client/index.html`, and `overlays/styles.ts`: the `#overlay-root` column becomes a top bar and one side panel; kept in view while a Data_Hall is open are the Position_Readout, the banners, the search field, the Health_Summary counts, the Next_Issue_Control, the Clear_Selection_Control, the Overview_Map, and the newest notification; the Hall_Selector, View_Layer_Control, Legend, Filter, Settings_Panel, Keyboard_Help, account panel, Operations list, and administration panels fold into one control each
    - The Association_Panel shows when a Hall_Item or a Group_Entity is selected and folds when the selection is cleared; each open panel taller than its space scrolls on its own; the administration panels open in one Overlay_Panel with a close control that Escape also activates; the Focus_Switch_Key and Tab reach the pinned controls first, then the Association_Panel and the details, then the folded controls
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.19_
  - [x] 21.2 Show the Start_View and the loading, failure, and empty states
    - New `packages/client/src/overlays/StartView.tsx`: Rackwalk's name, the count of Data_Halls of each Cloud_Connection or the statement that the list is loading, a control that opens the Hall_Selector, and a drawn backdrop of an empty hall bundled with the build, which moves slowly and stands still under reduced motion
    - `packages/client/src/transport/backend-client.ts` and `transport/hall-session.ts`: read the Layout and state response as a stream and report the stage (waiting for the Rackwalk_Backend, receiving with the megabytes so far, building the hall) and the elapsed seconds, shown at least twice per second with the Region name
    - A failed load shows the Data_Hall, the failure, a control that loads it again, and one that opens the Hall_Selector; a Data_Hall without a Rack shows that it holds no Equipment yet, with a control that opens the Hall_Selector
    - _Requirements: 10.10, 10.11, 10.12, 10.13, 10.18_
  - [x] 21.3 Arrive in a Data_Hall
    - New `packages/client/src/overlays/ArrivalCard.tsx`: when the camera reaches the Hall_Entrance of a newly opened Data_Hall, the Region name, the Cloud_Connection name, the counts of Rows and Equipment items, and the keys that walk, turn, and look, until the first camera move or for 10 seconds, announced through the Screen_Reader_Live_Region; one line with those keys and the key of the Keyboard_Help, with a dismiss control, while the User has not moved the camera in the Session
    - **Depends on decisions item 8** for the Arrival_Transition: once confirmed, `navigation/navigation-controller.ts` and `renderer/decoration-layer.ts` open the door and move the camera from behind it to the Hall_Entrance within 1.5 seconds, end it at the Hall_Entrance on a movement, turn, or look key or Pointer_Look_Mode and apply that input, and leave it out under reduced motion; it is a camera animation of the frame need where task 16 is built. Until then, or if it is rejected, the camera starts at the Hall_Entrance at once and the Arrival_Card shows from that moment
    - _Requirements: 10.6, 10.7, 10.8, 10.9, 10.16_
  - [x] 21.4 Show and announce the Position_Readout
    - New `packages/client/src/overlays/position-readout-model.ts` (pure): the Region name and where the camera stands: the Short_Row_Names of the Rows beside it and whether it stands in a Cold_Aisle, a Hot_Aisle, an outer aisle, an end aisle, or the cross aisle, from the geometry and the camera position
    - New `packages/client/src/overlays/PositionReadout.tsx`, updated within 250 milliseconds of each camera move; the `r` key announces it through the Screen_Reader_Live_Region
    - _Requirements: 10.14, 10.15_
  - [x] 21.5 Show new Critical notifications as toasts and count the unread ones
    - `packages/client/src/overlays/NotificationCenter.tsx` and `app/Shell.tsx`: each Critical notification that a State_Sync update adds shows as a toast at the top of the Hall_View for 8 seconds without moving keyboard focus, at most 3 at a time, newest first, with a Go_To_Control on a per-item toast; under reduced motion toasts appear and go without sliding or fading; the control of the Notification_Center shows the count that arrived since the User last opened it
    - The toast slide is overlay DOM and forces no Hall_Renderer frame (decisions item 48)
    - _Requirements: 11.11, 11.12, 11.13_
  - [x] 21.6 Write DOM tests for the overlay hierarchy and the states
    - happy-dom tests beside `app/Shell.tsx`, `StartView.tsx`, `ArrivalCard.tsx`, `PositionReadout.tsx`, and `NotificationCenter.tsx`: the pinned and folded controls and the focus order; the Association_Panel shows and folds; the administration panel closes on Escape; the loading stages and the elapsed time; the failure and empty messages; the Arrival_Card's content, timeout, and announcement; the hint line's dismissal; the Position_Readout's text for each kind of aisle and its announcement; the toast duration, limit, order, focus, Go_To_Control, and reduced-motion form, and the unread count
    - _Requirements: 10.9, 10.10, 10.11, 10.12, 10.13, 10.14, 10.15, 10.16, 10.18, 11.1, 11.2, 11.3, 11.4, 11.6, 11.7, 11.11, 11.12, 11.13, 11.19_

- [x] 22. Add the Legend, View_Links, copying, presentation aids, and the contrast modes
  - [x] 22.1 Build the Legend from the drawing tables
    - New `packages/client/src/overlays/legend-model.ts`: `legendModel(declarations, registry, colorBy)` from the appearance registry with its gauges, traffic marks, and Color_By_Modes, `HEALTH_ICON`, `LINK_HEALTH_PATTERNS`, the state-cue table, the Power_Indicator table, the highlight style table, the Rack_Looks, and `stepPalette` and `AVAILABILITY_ZONE_TINTS`, one entry per cue with a text name, listing only the kinds of the enabled Extensions and the plain fallbacks in use, and the palette of the active mode with the value of each step (design choice 17)
    - New `packages/client/src/overlays/Legend.tsx`, opened from its folded control and the `l` key; each sample drawn from the same entry that the Hall_Renderer draws from
    - _Requirements: 4.14, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6_
  - [x] 22.2 Write property test for the Legend
    - `packages/client/src/overlays/legend-model.property.test.ts`, over `arbClientPart`, `arbPublicDeclarations`, and resolved modes, against a reference built from the drawing tables
    - **Property 20: The Legend equals the drawable cues**
    - **Validates: Requirements 4.14, 12.2, 12.3, 12.5, 12.6**
  - [x] 22.3 Implement the View_Link codec
    - New `packages/client/src/overlays/view-link.ts`: `encodeViewLink(current, state, maxLength)` and `decodeViewLink(params)` with parameters chosen here (never `bench`): the Data_Hall identifier, the position in centimetres, the heading and pitch in tenths of a degree, and the selection key; every other parameter kept; the selection key left out where the path and query would exceed 2,048 characters (`RETURN_TO_MAX_LENGTH`); malformed parameters reported by name (design choice 19)
    - _Requirements: 18.1, 18.2, 18.7, 18.8, 18.9_
  - [x] 22.4 Write property test for the View_Link codec
    - `packages/client/src/overlays/view-link.property.test.ts`, with the new `arbViewLinkState` and `arbQuery` in `packages/client/test/support/arb/view-link.ts`, queries with `bench` and long selection keys included
    - **Property 28: View_Link round-trips through the query string**
    - **Validates: Requirements 18.2, 18.8, 18.10, 18.11**
  - [x] 22.5 Keep the page address current and open View_Links
    - `packages/client/src/app/bootstrap.ts` and `main.ts`: while a Data_Hall is open, replace the history entry with the encoded View_Link at most once every 500 milliseconds; a Copy link control copies the address and announces it
    - At start, View_Link parameters open the named Data_Hall without the Arrival_Transition, place the camera at the pose clamped into the Walkable_Area, record the earlier pose in the Viewpoint_History, and select the named Hall_Item or Group_Entity, looked up in the displayed state only; a missing Data_Hall opens the Hall_Selector with a message naming it; a missing item opens the hall at the pose with a message; a malformed parameter is ignored with a message naming it; no parameter is written into the page as markup
    - _Requirements: 15.11, 18.1, 18.3, 18.4, 18.5, 18.6, 18.7, 18.9, 18.11_
  - [x] 22.6 Copy an item's identifier
    - `packages/client/src/overlays/EntityDetailsPanel.tsx`: in the details of each entity and Component, a control that copies the shown identifier, announces it through the Screen_Reader_Live_Region, and shows the same statement for 2 seconds; where the browser refuses the clipboard, the identifier's text is selected with a statement that it is selected
    - _Requirements: 19.1, 19.2, 19.3_
  - [x] 22.7 Add the presentation aids
    - `packages/client/src/app/Shell.tsx` and `input/key-map.ts`: `h` hides every Overlay_Panel but the Disconnected_Banner, the Unavailable_Banner, the Stale_Indicator, and the Confirmation_Dialog and shows for 3 seconds which key shows them again; `h` or the Focus_Switch_Key shows them again, the latter moving focus to them; `f` toggles full screen of the page with its Overlay_Panels
    - `p` saves the current Hall_View frame without the Overlay_Panels as a PNG at the drawing buffer's resolution, named after the Region and the time, within 1 second, drawing and reading the frame in one task so that the buffer is still filled
    - `packages/client/src/bench/benchmark-walk.ts` gains a caption for each leg (the kind of aisle, the Row, and what the leg shows); `g` starts the Guided_Walk, in which `navigation/navigation-controller.ts` walks the path at the walking speed in a loop, shows and announces each caption, and stops where the camera is at any key, pointer move over the Hall_View, or click; under reduced motion it moves at once to the start of each leg, one every 6 seconds; the Guided_Walk is a camera animation of the frame need where task 16 is built
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8_
  - [x] 22.8 Follow forced colors and increased contrast
    - `packages/client/src/overlays/palette.ts`: `OVERLAY_TEXT_STYLES_HIGH_CONTRAST` at 7:1; `overlays/styles.ts`: under `prefers-contrast: more` that palette, control borders and the focus ring at 4.5:1, and a focus ring at least 3 CSS pixels wide; under `forced-colors: active` system colours with a border on every panel, control, and badge, the Health_State name in text on every badge, icons in the current text colour, and the Legend's colour samples kept in their own colours beside their names; the Hall_View canvas keeps its own colours in both modes
    - _Requirements: 23.1, 23.2, 23.3, 23.4, 23.7_
  - [x] 22.9 Write property test for the increased-contrast palette
    - `packages/client/src/overlays/palette.high-contrast.property.test.ts`, over every style of `OVERLAY_TEXT_STYLES_HIGH_CONTRAST` and `OVERLAY_TEXT_STYLES`, and the styles that the overlays of this spec use
    - **Property 31: Increased-contrast overlay text meets 7:1**
    - **Validates: Requirements 11.20, 23.5**
  - [x] 22.10 Write DOM tests for the Legend, View_Links, copying, and presentation aids
    - happy-dom tests: the Legend opens from its control and its key; the View_Link messages for a missing Data_Hall, a missing item, and a malformed parameter, and the replaced history entry at most every 500 milliseconds; the copy announcement and the selection on a refused clipboard; hiding and showing the panels, the PNG name, and the Guided_Walk's captions, announcements, stop, and reduced-motion form with a fake clock
    - _Requirements: 12.1, 18.1, 18.3, 18.4, 18.5, 18.6, 18.7, 19.2, 19.3, 20.1, 20.2, 20.4, 20.6, 20.7, 20.8_
  - [x] 22.11 Write the browser layout and accessibility checks of the Overlay_Panels
    - New `packages/client/test/browser/overlays-layout.browser.ts`: at 1366×768 and 1920×1080, with a Data_Hall open and nothing folded open or selected, the controls of Requirement 11, criterion 1 lie inside the viewport without scrolling and the Overlay_Panels cover at most 25 and 20 percent; an `axe-core` check of the Overlay_Panels reports no violation with `forced-colors: active`, with `prefers-contrast: more`, and with neither, the media features emulated through the Playwright provider; the focus ring is at least 3 CSS pixels wide under `prefers-contrast: more`
    - _Requirements: 11.5, 23.4, 23.6_

- [x] 23. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, then `npm run test:browser --workspace=@rackwalk/client` once. Ensure all tests pass, ask the user if questions arise.

- [x] 24. Fill Racks from the middle
  - **Depends on decisions item 12:** tasks 24.1 to 24.4 wait until the user chooses option A or B, and tasks 24.5 and 24.6 run only under option B. Until then, or under option C or a rejection, the Layout_Mapper keeps the lowest free run.
  - [x] 24.1 Implement the Middle_Out_Order
    - New `packages/backend/src/layout/middle-out.ts` (pure): `middleOutOrder(slotCount, height)`, the first Rack_Slots s from 1 to N − h + 1 by the distance between s + (h − 1) / 2 and (N + 1) / 2, nearest first, the higher run first on a tie (design choice 24)
    - _Requirements: 24.1_
  - [x] 24.2 Write unit tests for the Middle_Out_Order
    - `packages/backend/src/layout/middle-out.test.ts`: N = 40 and h = 1 gives 21, 20, 22, 19, 23, and so on; for every N from 1 to 48 and h from 1 to 4, the order equals a restatement of the glossary definition in the test. Property 33 does not check the order itself, so this test is required
    - _Requirements: 24.1_
  - [x] 24.3 Place new Equipment in the Middle_Out_Order
    - `packages/backend/src/layout/map-layout.ts`: replace `firstFreeRun` with a scan in `middleOutOrder`, including the first Equipment item of a new Rack; the choice of the Rack is unchanged
    - Run the backend suite once and update the tests that expect the lowest free run or Rack_Slot 1 (the hall-model layout tests and the administration export tests among them), so that they pass
    - _Requirements: 24.1, 24.2_
  - [x] 24.4 Write property test for the Middle_Out_Order
    - `packages/backend/src/layout/map-layout.middle-out.property.test.ts`, with `arbInventory`, `arbLayoutDefinition`, and `arbPreviousLayout` of `packages/backend/test/support/arb/`, the Previous_Layouts carrying the marker of task 24.5 where it exists
    - **Property 33: Middle_Out_Order fills from the middle and keeps the invariants**
    - **Validates: Requirements 24.1, 24.2, 24.3, 24.4**
  - [x] 24.5 Re-place each Data_Hall once within its Racks
    - Option B only. `packages/backend/src/storage/sqlite-storage.ts` and `storage.ts`: a column of `stored_layout` that marks a Layout placed in the Middle_Out_Order, added through the schema migration without raising `STORED_LAYOUT_SCHEMA_VERSION`, so that an older row stays usable and reads as unmarked
    - `layout/map-layout.ts`: `rePlaceWithinRack` places again, once, the Equipment items that no Layout_Definition entry places, within their own Racks, in the order of their previous first Rack_Slots, each in the free run first in the Middle_Out_Order; every Equipment item keeps its Rack and every Rack its Row and position; the mapping sets the marker; `inventory/inventory-service.ts` passes the marker from storage to the mapper and saves it
    - `packages/contract/src/records.ts` and `packages/backend/src/administration/records.ts`: a `re-placed` record for Administrators naming the Data_Hall
    - _Requirements: 24.5, 24.6_
  - [x] 24.6 Write property test for the re-placement
    - `packages/backend/src/layout/map-layout.re-placement.property.test.ts`, over stored Layouts placed before the Middle_Out_Order and Layout_Definitions that place some of their Equipment
    - **Property 34: The one-time re-placement keeps Racks and Rows**
    - **Validates: Requirements 24.5, 24.6**

- [x] 25. Add tags to Hosts and VMs
  - [x] 25.1 Declare the `tags` field of Hosts and VMs
    - `packages/backend/src/extensions/compute.ts`: the field `tags` (`string-list`, "Tags", not marked for display) for Host and VM (design choice 25)
    - **Depends on decisions item 13** for the search-field mark: once confirmed, `tags` is marked `searchField: true`; until then, or if it is rejected, it is declared without the mark, and the Filter of task 20.4 still reads it
    - _Requirements: 25.1, 25.7_
  - [x] 25.2 Read the tags of VMs on AWS and Azure
    - Move `tagEntries` from `packages/extension-generic/src/provider/shared.ts` to `packages/contract/src/provider-resource.ts`, unchanged, and import it there in the Generic providers
    - `packages/backend/src/adapters/aws/compute-provider.ts`: each VM's `tags` from the instance's `Tags` in the `DescribeInstances` response already read; `adapters/azure/compute-provider.ts`: from the `tags` of the virtual machine resource already read; `name=value` entries in the order of the tag names by UTF-16 code units; no new request and no new permission
    - _Requirements: 25.2, 25.3, 25.4_
  - [x] 25.3 Generate tags in the Simulated_Adapter
    - `packages/backend/src/adapters/simulated/generate.ts`: zero to three tags for each Host and VM from a fixed list of names and values, drawn from a random stream of their own derived from the Cloud_Connection's seed (`simulated/seed.ts`, `simulated/random.ts`), so that the draws of every existing seed-pinned scenario stay as they are
    - _Requirements: 25.5, 25.6_
  - [x] 25.4 Write property test for the tags
    - `packages/backend/test/tags.property.test.ts`, over seeds and `arbSimSettings` for the generator and generated tag sets for `tagEntries` and the AWS and Azure mappings through the mock clients
    - **Property 35: Tags are deterministic and ordered**
    - **Validates: Requirements 25.2, 25.5, 25.6**
  - [x] 25.5 Write unit and integration tests for the tags
    - `aws/compute-provider.test.ts` and `azure/compute-provider.test.ts` additions with `test/support/mock-aws-client.ts` and `mock-azure-client.ts` serving tags: each VM reports its tags, and the mocks record no request type beyond today's
    - Where decisions item 13 is confirmed: a search for a VM's tag finds the VM (`search/search-service.test.ts` addition)
    - _Requirements: 25.3, 25.4, 25.7_

- [x] 26. Add the Health_Rule summaries
  - **Depends on decisions item 14** for every sub-task: blocked until it is confirmed
  - [x] 26.1 Accept and publish the summaries
    - `packages/contract/src/extension.ts`: `DefaultHealthRuleDecl.summary?` and `ExtensionDeclarationPublic.healthRuleSummaries?` (by Health_Rule identifier); `contract/src/schemas/backend-config.ts`: `configuredHealthRuleSchema` gains an optional `summary` of 1 to 80 characters
    - `packages/backend/src/extensions/validate-declarations.ts`: a default rule's summary outside 1 to 80 characters is a startup fault
    - `packages/backend/src/extensions/registry.ts` (`publicPartsOf`): the summaries of the default rules of each Extension, and of each configured rule that has one in the public parts of each Extension that declares a kind the rule lists
    - _Requirements: 11.14, 11.15_
  - [x] 26.2 Write the summaries of the default Health_Rules
    - `packages/backend/src/extensions/compute.ts`, `packages/extension-network/src/declaration.ts`, and `packages/extension-generic/src/declaration.ts`: a plain summary of at most 80 characters for each default Health_Rule, such as "Status check reports a fault"
    - _Requirements: 11.16, 11.17, 11.18_
  - [x] 26.3 Write property test for the summary length
    - `packages/backend/src/extensions/validate-declarations.summary.property.test.ts`, with the new `arbSummary` of lengths 0 to 200 in `packages/backend/test/support/arb/declarations.ts`, through the declaration validator and the Backend_Configuration schema
    - **Property 32: Health_Rule summary length**
    - **Validates: Requirements 11.14**
  - [x] 26.4 Write unit tests for the published summaries
    - `server/hall-routes.test.ts` addition: the Data_Hall list carries the summaries of the default rules and of the configured rules that have one; tests beside each of the three declarations: every default rule has a summary of 1 to 80 characters
    - _Requirements: 11.15, 11.16, 11.17, 11.18_

- [x] 27. Build the Console_Links
  - [x] 27.1 Add the Console_Link types, the route, and the allowlist to the contract
    - `packages/contract/src/extension.ts`: `ConsoleLinkTarget` and `ProviderSupport.consoleLink?(target): string | undefined`; `contract/src/wire.ts`: `HALL_DATA_ROUTES.consoleLink` (`/api/console-link`) and its response, an address or the statement that the item has none
    - New `packages/contract/src/console-link.ts` (pure): `allowedConsoleLink(address, adapterType, region)`, the rules of Requirement 19, criterion 6 (`https`, no user name, password, or port, host `console.aws.amazon.com` or `<Region>.console.aws.amazon.com` for AWS, `portal.azure.com` for Azure), so that the backend and the client check the same rules; export it from `index.ts`
    - _Requirements: 19.5, 19.6, 19.11_
  - [x] 27.2 Serve the Console_Link route
    - `packages/backend/src/server/hall-routes.ts`: `GET /api/console-link` behind the access gate, for an entity or Component key: the Cloud_Connection's Production_Adapter calls the builder of the Provider_Support of the item's kind with its identifier, Region, and kind, without a request to the provider, and returns the address only where `allowedConsoleLink` accepts it; the Simulated_Adapter and kinds without a builder return no Console_Link
    - `packages/contract/src/records.ts` and `administration/records.ts`: a record for Administrators of each address that a builder returned outside the rules
    - _Requirements: 19.5, 19.6, 19.10, 19.12_
  - [x] 27.3 Build the Console_Links of VMs, Virtual_Interfaces, and Azure Generic_Resources
    - `packages/backend/src/adapters/aws/compute-provider.ts` and `adapters/azure/compute-provider.ts`: VMs, as `https://console.aws.amazon.com/ec2/home?region=<Region>#InstanceDetails:instanceId=<id>` and `https://portal.azure.com/#@/resource<resourceId>/overview` (design choice 20)
    - `packages/extension-network/src/provider/aws.ts` and `provider/azure.ts`: Virtual_Interfaces; the design gives no AWS form for a network interface, so use the EC2 console's network-interface view on the Region host, checked against the AWS console documentation and recorded in the code comment
    - `packages/extension-generic/src/provider/azure.ts`: each Generic_Resource by its resource identifier; the AWS Generic Provider_Support builds none (decisions item 32)
    - _Requirements: 19.7, 19.8, 19.9_
  - [x] 27.4 Write property test for the allowlist
    - `packages/backend/src/server/hall-routes.console-link.property.test.ts`, with the new `arbProviderAddress` in `packages/backend/test/support/arb/console-link.ts` (other hosts, ports, user information, other schemes, and look-alike hosts), through the route's builder call with a recording records sink
    - **Property 29: Console_Links are allowlisted or absent**
    - **Validates: Requirements 19.6, 19.12**
  - [x] 27.5 Write unit tests for the builders and the route
    - Tests beside each builder: the address of a VM on AWS and Azure, a Virtual_Interface on AWS and Azure, and an Azure Generic_Resource; `hall-routes.test.ts` additions: the route needs a Session, returns no Console_Link on the Simulated_Adapter and for an unknown key, and makes no provider request
    - _Requirements: 19.5, 19.7, 19.8, 19.9, 19.10_

- [x] 28. Add the new Rackwalk_Settings and read the stored rows of the earlier shape
  - [x] 28.1 Extend the settings schema
    - `packages/contract/src/settings.ts`: `RackwalkSettings` gains `lookSensitivity` (0.25 to 4, default 1), `sound` (default off), and `colorByMode` (one of `COLOR_BY_MODES`, default `none`); `rackwalkSettingsSchema` stays strict, and a body or stored row may leave out each new field (design choice 18)
    - **Depends on decisions items 10 and 11:** add `invertedLook` (default off) once item 10 is confirmed and `fieldOfView` (45 to 75, default 60) once item 11 is confirmed; leave each out while its item is open or rejected
    - _Requirements: 17.7_
  - [x] 28.2 Fill missing fields on the backend
    - `packages/backend/src/auth/session-routes.ts`: `PUT /api/settings` rejects an unknown key or a value out of range, and fills each new field that the body leaves out from the User's stored settings, or the default where none are stored
    - `packages/backend/src/storage/sqlite-storage.ts`: a stored row without the new fields reads with every earlier field as stored and each new field at its default; `STORED_SETTINGS_SCHEMA_VERSION` stays 1; the next save writes the new shape
    - _Requirements: 17.11, 17.12_
  - [x] 28.3 Extend the client settings
    - `packages/client/src/settings/settings.ts`: `sanitizeSettings` and `applyPatch` gain the new fields with their ranges and defaults, field by field
    - _Requirements: 17.7_
  - [x] 28.4 Write property test for the settings round trip and migration
    - `packages/backend/src/storage/sqlite-storage.settings-migration.property.test.ts`, with `arbSettings` and the new `arbStoredRow` of the earlier shape in `packages/backend/test/support/arb/settings.ts`, through the route and the in-memory SQLite storage; it runs in the backend because it needs the route and the stored rows (see the Overview)
    - **Property 27: Rackwalk_Settings round-trip and migration**
    - **Validates: Requirements 17.7, 17.11, 17.12, 17.13, 17.14**
  - [x] 28.5 Update the existing settings tests
    - `sqlite-storage.settings.property.test.ts`, `session-routes.test.ts`, the client settings tests, and the settings arbitraries of both packages cover the new fields, so that they pass
    - _Requirements: 17.7, 17.11_

- [x] 29. Read, step, and send measured activity
  - **Depends on decisions item 15** for every sub-task of tasks 29 and 30: blocked until it is confirmed
  - [x] 29.1 Add the Activity_Interval, the activity values, and the status fields to the contract
    - `packages/contract/src/connection.ts`: `SimSettings` gains the Activity_Interval (0 or 10 to 3,600 seconds, default 60); `CloudConnectionStatus` gains `lastActivityRead` (epoch milliseconds or null) and the Activity_Interval in seconds, which the client needs to judge staleness (Requirement 26, criterion 18)
    - `contract/src/schemas/backend-config.ts` and `contract/src/admin.ts`: the Activity_Interval of an AWS or Azure Cloud_Connection (0 or 300 to 3,600 seconds, default 0) in the adapter settings of the Backend_Configuration and of a saved Cloud_Connection
    - `contract/src/adapter.ts`: the stepped `ActivityValues` of an entity or a Component and the Cloud_Adapter method that reads them for a Cloud_Connection; the feature identifiers `vm-activity` and `interface-activity`
    - _Requirements: 26.1, 26.2, 26.5, 26.14_
  - [x] 29.2 Declare the activity fields
    - `packages/backend/src/extensions/compute.ts`: the VM fields `cpuUtilization`, `memoryUtilization`, `networkInBitsPerSecond`, and `networkOutBitsPerSecond` under the feature `vm-activity`; `packages/extension-network/src/declaration.ts`: `trafficInBitsPerSecond` and `trafficOutBitsPerSecond` of Virtual_Interface and Network_Port under `interface-activity`; no default Health_Rule of either reads an Activity_Value, and tests beside both declarations check that
    - _Requirements: 26.3, 26.4, 26.15, 26.16_
  - [x] 29.3 Step the measured values with a margin
    - New `packages/backend/src/adapters/activity-steps.ts` (pure): a percentage rounded down to a multiple of 10, and traffic as the power of ten of bits per second at or below the measured value, from 0 through 1,000 to 100,000,000,000; a reported value changes only when the measured value passes the reported step's boundary by at least 2 percentage points or 20 percent; every Cloud_Adapter reports through it
    - _Requirements: 26.10_
  - [x] 29.4 Generate activity in the Simulated_Adapter
    - `packages/backend/src/adapters/simulated/generate.ts` and `simulated/schedule.ts`: random walks of the Activity_Values of every VM, Virtual_Interface, and Network_Port and of the `cpuUtilization` and `memoryUtilization` of every Host, from the Cloud_Connection's seed and the read time only, each percentage moving by at most 20 points per Activity_Interval; `simulated/capabilities.ts`: both activity features while the Activity_Interval is above 0
    - _Requirements: 26.5, 26.8, 26.9_
  - [x] 29.5 Send activity changes through the `ActivityQueue`
    - New `packages/backend/src/sync/activity-queue.ts` (pure): `ActivityQueue` with `offer`, `take(max)`, and `pending`, one per Data_Hall: a later read replaces an unsent value, an item whose new value equals its last sent value leaves the queue, and `take` gives up to `max` items from a cursor over the items by key that wraps around
    - `packages/backend/src/sync/scheduler.ts`: once per second, at most 1,000 items of each Data_Hall's queue join that Data_Hall's update
    - **Decisions item 50:** built as option A proposes, which the design follows whether or not it is confirmed; if the user chooses option B, C, or D, change this task before it runs
    - _Requirements: 26.11, 26.12_
  - [x] 29.6 Read activity on a timer of its own
    - `packages/backend/src/inventory/inventory-service.ts`: while a Cloud_Connection's Activity_Interval is above 0, read its Activity_Values once per Activity_Interval with the Cloud_Connection's credentials, on a timer apart from the Refresh_Interval, fold them into the field values it holds, and offer the changes to the `ActivityQueue`
    - A failed read keeps the last values, records the failure for Administrators with the Cloud_Connection (a new record kind in `packages/contract/src/records.ts` and `administration/records.ts`), and leaves the Unavailable mark and the failing-reads state unchanged; a successful read sets `lastActivityRead`
    - _Requirements: 26.5, 26.13, 26.14_
  - [x] 29.7 Write property test for the activity values
    - `packages/backend/test/activity.property.test.ts`, with the new `arbValueSequence`, `arbSeed`, and `arbActivityReads` (item sets of up to a few thousand and reads offered at generated times) in `packages/backend/test/support/arb/activity.ts`, over the Simulated_Adapter, `activity-steps.ts`, and the `ActivityQueue` with one `take(1000)` per second
    - **Property 36: Activity values step, hold, and stay deterministic**
    - **Validates: Requirements 26.8, 26.9, 26.10, 26.11**
  - [x] 29.8 Check the Activity_Interval at startup and on save
    - `packages/backend/src/config/validate-config.ts`: a value outside the range of its adapter type aborts startup naming the Cloud_Connection; `administration/administration-service.ts`: such a value refuses the save naming the Cloud_Connection; `packages/client/src/admin/connection-form.ts`: the field with the same checks for each adapter type (decisions item 15)
    - _Requirements: 26.1, 26.2_
  - [x] 29.9 Write property test for the Activity_Interval range
    - `packages/backend/test/activity-interval.property.test.ts`, over generated values for each adapter type, through the Backend_Configuration loader and the administration save
    - **Property 37: The Activity_Interval range is checked**
    - **Validates: Requirements 26.1, 26.2**
  - [x] 29.10 Write integration tests for measured activity
    - New `packages/backend/test/activity.integration.test.ts` on the Simulated_Adapter with a fake clock: State_Sync sends the activity changes in updates of at most 1,000 items at least 1 second apart; the Cloud_Connection_Status carries `lastActivityRead`; a failing read keeps the values, records the failure, and leaves the status flags unchanged; an Activity_Interval of 0 reads nothing
    - _Requirements: 26.5, 26.11, 26.13, 26.14_

- [x] 30. Read activity from AWS and Azure
  - [x] 30.1 Read CloudWatch metrics on AWS
    - `packages/backend/package.json` `dependencies`: `@aws-sdk/client-cloudwatch` at the version line of the other `@aws-sdk/*` packages, checked with `npm view`; run `npm install` once
    - `packages/backend/src/adapters/aws/client.ts`: a CloudWatch client per Region whose sender admits `GetMetricDataCommand` only; `CPUUtilization`, `NetworkIn`, and `NetworkOut` of `AWS/EC2` per instance over the last complete period of 5 minutes, up to 500 metrics per request, the byte counts turned into bits per second; no `memoryUtilization` and no value of a Virtual_Interface; the Compute Provider_Support covers `vm-activity` only
    - `packages/backend/test/support/mock-aws-client.ts`: a fake CloudWatch client that serves metrics and records each request
    - _Requirements: 26.5, 26.6, 26.19_
  - [x] 30.2 Read batch metrics on Azure
    - `packages/backend/package.json` `dependencies`: the Azure SDK client for the regional `metrics:getBatch` endpoint, chosen and checked with `npm view` (the design names the API, not the package); run `npm install` once
    - `packages/backend/src/adapters/azure/client.ts`: calls to `<region>.metrics.monitor.azure.com` with up to 50 resources of one subscription, Region, and resource type each; `Percentage CPU`, 100 minus `Available Memory Percentage`, `Network In Total`, and `Network Out Total` of each virtual machine, and `BytesReceivedRate` and `BytesSentRate` of each network interface, over the last complete period of 5 minutes, turned into bits per second; HTTP 529 is a rate-limit response; the Compute and Network Provider_Supports cover `vm-activity` and `interface-activity`
    - `packages/backend/test/support/mock-azure-client.ts`: a fake batch client that serves metrics and records each request
    - _Requirements: 26.5, 26.7, 26.20_
  - [x] 30.3 Write unit tests for the provider activity reads
    - `aws/client.test.ts` and `azure/client.test.ts` additions with the mocks: the periods, the batch sizes, the unit conversions, the grouping by subscription, Region, and type, the rate-limit and refused-read classification, and that the AWS client sends no request beyond `GetMetricData` for activity
    - _Requirements: 26.6, 26.7, 26.19, 26.20_
  - [x] 30.4 Document the activity reads and check the Azure role
    - `README.md`: add `cloudwatch:GetMetricData` to the AWS policy, describe the Activity_Interval of each adapter type and its default, and give the price formulas of decisions item 37
    - Check against Microsoft's built-in role definitions whether the Reader role grants the actions that `metrics:getBatch` needs, and record the finding with its source in the README and in a follow-up note of decisions item 37; if Reader does not grant them, stop and ask the user before relying on Requirement 26, criterion 20
    - _Requirements: 26.19, 26.20_

- [x] 31. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 32. Show the new backend data in the client
  - [x] 32.1 Build the Settings_Panel
    - New `packages/client/src/overlays/SettingsPanel.tsx`, opened from its folded control and the `u` key: a control with the current value for the walking speed (0.5 to 5 in steps of 0.1), the Component_Draw_Distance (2 to 40 in steps of 1), the reduced-motion preference, the Focus_Switch_Key, the Reduced_Detail_Mode, the look sensitivity (0.25 to 4 in steps of 0.25), the sound, the Color_By_Mode, and, where task 28.1 adds them, the inverted look and the field of view (45 to 75 in steps of 1); each change applies by the next frame and is stored; a control sets every setting to its default
    - Changing the Focus_Switch_Key takes the next key pressed, refuses Tab, Shift, Control, Alt, and Meta, cancels on Escape, and names the command that a key of another Hall_View command will no longer start and asks for confirmation
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6_
  - [x] 32.2 Apply the look sensitivity, the inverted look, and the field of view
    - `packages/client/src/navigation/navigation-controller.ts`, `input/input-controller.ts`, and `renderer/camera.ts`: the turn per pixel of Pointer_Look_Mode and of the sideways scroll times the look sensitivity; the Hall_View drawn with the field of view of the Rackwalk_Settings, narrowed by the zoom of task 19.9
    - **Depends on decisions items 10 and 11:** the inverted look tilts the camera down for an upward pointer move only once item 10 is confirmed, and the field of view setting applies only once item 11 is confirmed
    - _Requirements: 17.8, 17.9, 17.10_
  - [x] 32.3 Offer and store the Color_By_Mode
    - New `packages/client/src/overlays/ColorByControl.tsx`, also in the Settings_Panel: the modes of `offeredColorByModes` for the open Data_Hall (decisions item 49 as task 4.4 implements it); a choice is stored in the Rackwalk_Settings, and `app/bootstrap.ts` and `app/store.ts` apply the stored mode, or None where it is not offered, in every Data_Hall the User opens, as the render setting of task 14.2
    - _Requirements: 4.4, 4.5, 4.13_
  - [x] 32.4 Write the plain reasons and the notification body
    - **Depends on decisions item 14:** blocked until it is confirmed; until then, or if it is rejected, notifications keep the text of hall-view Requirement 3, criterion 12 as written
    - `packages/client/src/health/reasons.ts`: the plain reason, the summary of the notification's Health_Rule from `healthRuleSummaries`, or each input Health_Signal written as "<signal> is <value>"; `overlays/overlay-text.ts`: the body with the Health_State badge, the kind and name of the entity cut with an ellipsis where it would take more than one line, the Short_Row_Name, the Short_Rack_Name, the Rack_Slot, the plain reason, and the time since arrival; `overlays/NotificationCenter.tsx`: details with the Health_Rule identifier and the input values
    - _Requirements: 11.8, 11.9, 11.10_
  - [x] 32.5 Write property test for the notification body
    - `packages/client/src/overlays/overlay-text.notification.property.test.ts`, with the new `arbNotification` in `packages/client/test/support/arb/notifications.ts`, with and without a summary
    - **Property 38: The plain reason and the notification body**
    - **Validates: Requirements 11.8, 11.9, 11.10**
  - [x] 32.6 Show the activity gauges and traffic marks and their staleness
    - `packages/client/src/renderer/equipment-layer.ts`, `renderer/component-layer.ts`, and `render-model/quantity.ts` callers: an activity gauge or traffic mark is laid out only where the Capability_Set of the Data_Hall's Cloud_Connection includes the feature under which its field is declared; where `lastActivityRead` is older than 3 times the Activity_Interval of the Cloud_Connection_Status, they draw as empty outlines and their tooltips show the time of the last read
    - _Requirements: 26.17, 26.18_
  - [x] 32.7 Open items at the provider
    - `packages/client/src/overlays/EntityDetailsPanel.tsx` and `transport/backend-client.ts`: opening the details of an entity or a Component requests `GET /api/console-link`; where an address returns, a control labelled "Open in the AWS console" or "Open in the Azure portal" checks it again with `allowedConsoleLink` of the contract and opens it in a new browsing context with `noopener` and `noreferrer`
    - _Requirements: 19.4, 19.11_
  - [x] 32.8 Add the sound
    - New `packages/client/src/audio/sound.ts`: the Ambient_Sound and the Critical_Chime generated with the Web Audio API, the ambience at least 12 decibels below the chime; nothing plays while the sound setting is off; the ambience loops while a Data_Hall is open and the page is visible, and resumes when the page becomes visible; the chime plays once for each update that adds Critical notifications, at most once in 10 seconds; every sound is silent within 0.5 seconds of the page becoming hidden
    - A sound control beside the Position_Readout and in the Settings_Panel, and the `v` key; the choice is stored; while the browser does not yet allow sound, the control states that the sound starts with the next click or key press, and the sound starts then
    - _Requirements: 1.1, 22.1, 22.2, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 22.9_
  - [x] 32.9 Write DOM and unit tests for the client wiring
    - happy-dom tests: the Settings_Panel's controls, ranges, refused and conflicting Focus_Switch_Keys, and defaults control; a stored Color_By_Mode applied and replaced by None where not offered; the look sensitivity and, where built, the inverted look and the field of view; the activity gauges left out without their feature and drawn stale; the Console_Link control's labels, check, and `noopener`; the sound with a mock `AudioContext` (off by default, level, chime throttle, silence on hide, resume, and the pending statement)
    - _Requirements: 4.13, 17.1, 17.3, 17.4, 17.5, 17.6, 17.8, 17.9, 19.4, 19.11, 22.1, 22.4, 22.5, 22.6, 22.7, 22.8, 26.17, 26.18_

- [x] 33. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, then `npm run test:browser --workspace=@rackwalk/client` once. Ensure all tests pass, ask the user if questions arise.

- [x] 34. Add the all-three-Extensions benchmark profile and the Reduced_Detail_Mode measurements
  - [x] 34.1 Add the `all` profile to the scale hall
    - `packages/backend/bench/support/scale-hall.ts`: `ScaleHallProfile` and `SCALE_HALL_PROFILES` gain `all`: modules `[computeExtension, networkExtension, genericExtension]` in one Data_Hall at the full scale target of Assumption 7: 2,000 Hosts, 20,000 VMs, the network scale (500 Switches, 50,000 Network_Ports, 80,000 Virtual_Interfaces, 25,000 Network_Cables, 4,000 Networks), and 20,000 Generic_Resources, with the Simulated Activity_Interval at its default where task 29 is built; where a count range of an Extension does not reach the target, stop and ask the user; expected counts and a change round that mixes the three Extensions (decisions item 47)
    - _Requirements: 27.1_
  - [x] 34.2 Report the frame rate, the load, the update, the draw calls, and each Reduced_Detail row
    - `packages/backend/bench/client/benchmark-walk.walk.ts` and `packages/client/src/bench/bench-mode.ts`: with `RACKWALK_BENCH_PROFILE=all`, every View_Layer on, every effect on, and every setting at its default, report each 60-second window and the slowest with the Reduced_Detail_Mode inactive, active, and with each row of the Requirement 27 table turned off one at a time through the switches of task 14.4; the time to a navigable Hall_View, counting the Arrival_Transition as navigable from its first frame; a 1,000-change update with its Change_Pulses, from receipt to the frame that shows it; and the draw calls per frame from the renderer's counters, at most 200
    - The report fails on a bound of Requirement 27, criteria 2 to 5 and 8, unless `RACKWALK_BENCH_REPORT_ONLY` is set for a machine below the Reference_Hardware
    - _Requirements: 27.2, 27.3, 27.4, 27.5, 27.7, 27.8_
  - [x] 34.3 Measure the delivery of activity updates
    - `packages/backend/bench/hall-data.perf.ts` with `RACKWALK_BENCH_PROFILE=all` and 50 connected State_Sync sockets: a full read of Activity_Values at the scale target, each update at most 1,000 items, delivered within hall-model Requirement 7, criteria 3 and 6, counted from the moment State_Sync forms the update (decisions item 50); runs only where task 29 is built
    - _Requirements: 26.12_
  - [x] 34.4 Check that the draw calls do not grow with the hall
    - New `packages/client/test/browser/draw-calls.browser.ts`: two halls with the same declarations and appearances, one with four times the Racks, Equipment, Components, and Links of the other, draw the same number of draw calls per frame, at most 200
    - _Requirements: 27.5_
  - [x] 34.5 Write unit tests for the `all` profile
    - `packages/backend/test/scale-hall-profile.test.ts` additions: `scaleHallConfig` with `all` enables exactly the three Extensions with the counts above, `benchProfile` reads `all`, and the other profiles are unchanged
    - _Requirements: 27.1_

- [x] 35. Run the benchmarks once and record the results
  - Build the client, then run `npm run bench:client` and `npm run bench` once each with `RACKWALK_BENCH_PROFILE=all`, never in watch mode; on a machine below the Reference_Hardware set `RACKWALK_BENCH_REPORT_ONLY` and say so in the record
  - Record the reports (each 60-second window, the slowest, every Reduced_Detail row, the navigable time, the update time, the draw calls, the activity delivery, the browser, the GPU renderer string, and the machine) in `.kiro/specs/hall-view/rendering-spike.md` under the measurements still owed, and report any bound that is not met to the user instead of changing a bound
  - _Requirements: 26.12, 27.1, 27.2, 27.3, 27.4, 27.5, 27.7, 27.8_

- [x] 36. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, then `npm run test:browser --workspace=@rackwalk/client` once. Ensure all tests pass, ask the user if questions arise.

### Zone blocks (amendment of 2026-12-02)

Tasks 37 to 48 build the zone-block amendment of `design.md` ("The zone blocks (amendment of 2026-12-02)", design choices 28 to 35, Properties 39 to 47, and the extended Properties 2, 11, and 20). They read the block geometry of hall-view and define none of it.

**Prerequisite.** These tasks need hall-view tasks 22 to 25 (`.kiro/specs/hall-view/tasks.md`) done first, above all task 24.2 (`placeHall` with `blocks`, `blockAisles`, `AisleSegment.kind`, and the `RowPlacement` fields `block`, `side`, `indexInBlock`, and `indexOnSide`) and task 25.1 (`placeDecoration` over the sides of each block, with the `LightedAisleKind` `block` and the Block_Aisle Light_Fixtures). Those hall-view tasks in turn need hall-model tasks 19 and 20 (`.kiro/specs/hall-model/tasks.md`: `LayoutAndState.racksPerRow`, the `racks-per-row` HallChange, and `DisplayedState.racksPerRow`). Task 44 also needs hall-view task 27 (`blockOutlines` and the outlines on the Overview_Map), and task 45 needs hall-view tasks 25.7 and 25.8 (the Benchmark_Walk and the Position_Readout ordered by side and block). Task 37 checks for all of them and is the first wave of these tasks in the Task Dependency Graph.

**Keeping the build green.** From task 38 to task 47, `npm run build` and `npm run typecheck` pass after every sub-task: where a sub-task changes a signature that a test calls, it changes the call with the smallest change that compiles, such as passing the geometry to `walkLegs`. The only tests that may fail in that span are the assertions that task 47 lists, because they hold today's classing, readout text, captions, or Legend groups. Task 48 is the first checkpoint at which every test passes.

**Tests and baselines that hall-view also changes.** hall-view task 28 restates several of the same files for the arrangement of Rows in blocks (columns become sides and blocks). Each sub-task of task 47 runs after the hall-view sub-task that changes the same file, and changes only what this amendment adds. The digest baseline `low-equipment-baseline.json` is recorded once, by hall-view task 28.6, after the changes of both specs (task 47.8).

- [x] 37. Confirm the hall-view and hall-model prerequisites of the zone blocks
  - Check that hall-view tasks 22 to 25 are done, and with them hall-model tasks 19 and 20: `packages/client/src/geometry/place-hall.ts` exports `BlockPlacement` (with `outline`, `band`, `rowsSpan`, and `crossEntries`), `BlockAisle` (with `rect`, `near`, `far`, `crossing`, and `between`), `HallGeometry.blocks` and `blockAisles`, `AisleSegment.kind` (`shared`, `outer`, or `block`), `RowPlacement.block`, `side`, `indexInBlock`, and `indexOnSide`, and `blockOfRow`; `placeDecoration` places the Cooling_Units by `side`, pairs Cold_Aisles and Hot_Aisles within one side of one block, and places the Light_Fixtures of `LightedAisleKind` `block`; and `DisplayedState.racksPerRow` reaches the geometry options
  - Check that hall-view task 27 (for task 44) and hall-view tasks 25.7 and 25.8 (for task 45) are done, or note which of tasks 44 and 45 must wait
  - Where a prerequisite is missing, stop and ask the user instead of adding it here, because the block geometry belongs to hall-view and the Racks_Per_Row data to hall-model
  - _Requirements: 5.14, 28.1 (prerequisite check only)_

- [x] 38. Derive the Block_Tints with the real colour modules
  - [x] 38.1 Add the hue angle and the inverse CIELAB conversion
    - `packages/client/src/a11y/colour.ts`: `hueAngle(lab)`, the CIELAB hue in degrees in [0, 360), 0 without chroma, and `labToHex(lab)`, the 8-bit sRGB `#rrggbb` of a CIELAB colour under D65, or null outside the sRGB gamut ("Components and Interfaces", "Blocks")
    - Pure: no `three`, no DOM; the existing functions of the module stay unchanged
    - _Requirements: 28.1, 28.10_
  - [x] 38.2 Write unit tests for `hueAngle` and `labToHex`
    - `packages/client/src/a11y/colour.test.ts` additions: `labOf(labToHex(lab))` returns `lab` within the 8-bit rounding for colours inside the gamut; `labToHex` gives null for a colour outside it, such as L* 50 at chroma 150; `hueAngle` gives 0 for a neutral grey and the published hue of each sRGB primary
    - The derivation of task 38.3 scans with these functions, so the test is required
    - _Requirements: 28.1, 28.10_
  - [x] 38.3 Implement `deriveBlockTint` and regenerate the Block_Tint table
    - New `packages/client/src/render-model/block-tint.ts` (pure): `BlockTint` (`outline`, `rackTop`, `name`), `BLOCK_TINT_CHROMA` = 6, `deriveBlockTint(zoneTint, frameTints)`, `ZONE_BLOCK_TINTS` (index-aligned with `AVAILABILITY_ZONE_TINTS`), `REGIONAL_BLOCK_TINT`, `blockTintOf(block, zoneTints)`, and `blockTints(geometry)` (design choice 28)
    - `deriveBlockTint` takes the hue angle of the zone tint (no hue and chroma 0 for the Regional_Block), fixes the chroma at 6, scans L* upward in steps of 0.1 with `labToHex`, and keeps for each tone the first colour that passes the tests of design choice 28: `name` from L* 80 (at least 20.5 from each Health_State colour, at least 4.5:1 against `onScreenColour(HALL_COLOURS.floorTile, "py")`); `rackTop` from L* 15 (under the top shade at least 1.35:1 against the front of every frame tint, at least 20.5 from each Health_State colour, and the `name` tone at least 4.5:1 against it); `outline` from L* 20 (under the top shade at least 1.7:1 against the floor tile as drawn and at least 20.5 from each Health_State colour); every tone with a chroma of at least 4 and less than 12 and a hue within 5 degrees of the zone tint's, as given and under the top shade where it is drawn on a top face, and a Regional tone with a chroma of at most 2. Where the scan finds no passing colour for a tone, stop and ask the user
    - The `frameTints` are the plain frame tint of `HALL_COLOURS` and the frame tints of the Rack_Looks of the Compute, Network, and Generic client parts, passed in, so that the module names no Extension
    - `blockTintOf` looks up the tint that `availabilityZoneTints` gives the block's zone, takes its index in `AVAILABILITY_ZONE_TINTS`, and returns `ZONE_BLOCK_TINTS[index]`, or `REGIONAL_BLOCK_TINT` for the Regional_Block; a tint outside the table throws a `RangeError` (Error Handling, "Block faults")
    - **Regenerate the table.** The tone values and figures in design choice 28 came from a scratch run on 2026-12-02 on copies of `labOf`, `ciede2000`, `contrastRatio`, and the top shade of 1.9 outside the repository, not from these modules. Write a one-off script, `packages/client/test/support/generate-block-tints.ts`, run once with `node`, that calls `deriveBlockTint` with the real `a11y/colour.ts`, `a11y/contrast.ts`, `render-model/shading.ts`, `render-model/color-by.ts`, `overlays/palette.ts`, and the registered Rack_Looks, and prints the thirteen Block_Tints with the figures that design choice 28 lists (the L* and chroma of each tone, the smallest CIEDE2000 difference from a Health_State colour, and each contrast). Write its results into `ZONE_BLOCK_TINTS` and `REGIONAL_BLOCK_TINT` as constants, and the figures into the module comment
    - Compare every regenerated tone with the table of design choice 28. Report each difference to the user in the task summary, with the index, the tone, the design's value, the regenerated value, and the figures of both; do not change `design.md`, and do not adjust the derivation to reproduce the design's values
    - _Requirements: 28.1, 28.3, 28.5, 28.10, 28.11, 28.12, 28.20_
  - [x] 38.4 Write the unit test that ties the table to the derivation
    - `packages/client/src/render-model/block-tint.test.ts`: each `ZONE_BLOCK_TINTS[i]` equals `deriveBlockTint(AVAILABILITY_ZONE_TINTS[i], frameTints)` and `REGIONAL_BLOCK_TINT` equals `deriveBlockTint(null, frameTints)`, over the real frame tints; `blockTintOf` gives two blocks whose zones take the same Color_By tint the same Block_Tint, and throws a `RangeError` for a tint outside `AVAILABILITY_ZONE_TINTS`
    - The test keeps the constants and the function from drifting apart (design, "The zone-block tests"), so it is required
    - _Requirements: 28.1, 28.10_
  - [x] 38.5 Add the zoned Data_Hall arbitrary
    - New `packages/client/test/support/arb/zoned-hall.ts`: `arbZonedDataHall`, Rows whose `availabilityZone` comes from a pool of up to 14 zone names, so that the tints wrap, plus null for the Regional_Block, at any positions, so that the blocks interleave; zone names of 1 to 40 characters, including `regional`, the forms of `simulatedZoneName` and AWS, and names long enough to need the narrowing and the lowered em height of design choice 29; Row lengths from 0 to Racks_Per_Row Racks (design, Testing Strategy)
    - Where hall-view task 23.2 added a zoned generator to `packages/client/test/support/arb/geometry.ts`, build on it instead of a second one
    - _Requirements: 28.1_
  - [x] 38.6 Write property test for the Block_Tint hue and chroma
    - `packages/client/src/render-model/block-tint.property.test.ts`, over `arbZonedDataHall` and `blockTints`, with the real colour modules as oracles
    - **Property 39: Block_Tints keep the zone's hue at a low chroma**
    - **Validates: Requirements 28.1, 28.5, 28.11, 28.12, 28.20**
  - [x] 38.7 Write property test for the Block_Tint difference from the Health_State colours
    - `packages/client/src/render-model/block-tint.health.property.test.ts`, over `arbZonedDataHall`: the `outline` and `rackTop` tones under the top shade, the `name` tone on the floor and on the Rack tops, and the `name` tone as the Overview_Map stroke, at full coverage
    - This follows the reading of criterion 10 at full coverage that `design.md`, "Problems found in the requirements", records and that is not yet an item of `decisions.md`; if the user asks for another reading, stop and ask how to change this test
    - **Property 40: Block_Tint colours stay apart from the Health_State colours**
    - **Validates: Requirements 28.10**
  - [x] 38.8 Write property test for the Block_Tint contrasts
    - `packages/client/src/render-model/block-tint.contrast.property.test.ts`, over every Block_Tint of `ZONE_BLOCK_TINTS` and `REGIONAL_BLOCK_TINT` and every frame tint of the Rack_Looks with the plain frame tint, with `onScreenColour` and `contrastRatio`; the Overview_Map background is `SURFACES.panel`
    - **Property 41: Block_Tint contrasts**
    - **Validates: Requirements 28.3, 28.5, 28.11, 28.12, 28.20**

- [x] 39. Class the Cold_Aisles and Hot_Aisles within one side of one block
  - [x] 39.1 Implement `temperatureAisleKind` and use it in `placeDecoration`
    - `packages/client/src/geometry/place-hall.ts`: `temperatureAisleKind(aisle)` gives `"cold"` for an `AisleSegment` of kind `shared` with face `front`, `"hot"` for kind `shared` with face `rear`, and null for kind `outer` or `block` (design choice 33)
    - `placeDecoration` calls it for each pair of neighbouring Rows on one side of one block; where hall-view task 25.1 landed with an inline test of `aisle.face`, replace that test with the call. Change the header of `TemperatureAisle` from "between two Rows of one column" to "two neighbouring Rows on one side of the cross aisle within one block"
    - `geometry/re-place-hall.ts` carries the Decoration unchanged, so `rePlaceHall` still equals `placeHall`
    - _Requirements: 5.2, 5.3, 5.4, 5.14_
  - [x] 39.2 Keep the Block_Aisle floor plain, without signs, and clear of Cooling_Units
    - `packages/client/src/renderer/decoration-layer.ts`: confirm that the floor splits tiles only along `decoration.temperatureAisles`, so every tile of a Block_Aisle is the plain floor tile without a tint or perforation; confirm that aisle signs are made only for each `TemperatureAisle`, so none hangs over a Block_Aisle, and that each Cooling_Unit stands within its Row band; change code only where it differs (design choice 33)
    - _Requirements: 5.2, 5.3, 5.4, 5.8_
  - [x] 39.3 Write property test for the Cold_Aisles, Hot_Aisles, signs, and floor of the blocks
    - New `packages/client/src/geometry/place-hall.temperature-aisles.property.test.ts`, over `arbZonedDataHall` and `arbGeometryOptions`: the partition by `temperatureAisleKind`, every `TemperatureAisle` between two Rows of one block and side whose `indexOnSide` differ by 1, no Block_Aisle point in a `TemperatureAisle`, two signs per `TemperatureAisle` and none above a Block_Aisle, and the plain tile in every Block_Aisle floor piece; task 40.2 adds the Light_Fixture clause to this file
    - **Property 46: Cold_Aisles and Hot_Aisles lie within one side of one block, and Block_Aisles are plain and lit**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.14**
  - [x] 39.4 Extend the Cooling_Unit property to the Block_Aisles
    - `packages/client/src/geometry/place-hall.cooling.property.test.ts`: generate zoned halls with `arbZonedDataHall` beside the existing Layouts, and check that every Block_Aisle keeps its width clear of Cooling_Units and stays reachable from the Hall_Entrance; the existing clauses stay as they are
    - **Property 11: Cooling_Units keep the aisles, and low-chroma tints**
    - **Validates: Requirements 5.3, 5.8, 5.9, 6.1**

- [x] 40. Light the Block_Aisles
  - [x] 40.1 Check the `block` Light_Fixtures and their treatments
    - `packages/client/src/geometry/place-hall.ts`, `render-model/static-hall.ts` (`lightFixtureBoxes`), `renderer/decoration-layer.ts`, and `renderer/lighting.ts`: confirm that hall-view task 25.1 places one Light_Fixture of `LightedAisleKind` `block` along the centre line of each Block_Aisle on each side of the cross aisle, at least 2.7 metres high, and no `front`, `rear`, or `outer` fixture inside a Block_Aisle; that `lightFixtureBoxes` draws them in the emissive material, as unlit strips in the Reduced_Detail_Mode, and leaves them out while the Overhead_View is active; and that `lighting.ts` builds a pool of light for every entry of `decoration.lightFixtures`, so each Block_Aisle pool lies on the centre line between the two outlines (design choice 33; decisions item 60). Change code only where it differs
    - _Requirements: 6.1_
  - [x] 40.2 Add the Light_Fixture clause to the Property 46 test
    - `packages/client/src/geometry/place-hall.temperature-aisles.property.test.ts`: each Block_Aisle has exactly one fixture of kind `block` on each side of the cross aisle, along its centre line and at least 2.7 metres high, and no fixture of kind `front`, `rear`, or `outer` lies inside a Block_Aisle
    - **Property 46: Cold_Aisles and Hot_Aisles lie within one side of one block, and Block_Aisles are plain and lit**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.14, 6.1**
  - [ ]* 40.3 Write unit tests for the drawing of the Block_Aisle fixtures
    - `packages/client/src/renderer/decoration-layer.test.ts` additions: a `block` fixture is drawn in the emissive material, as an unlit strip in the Reduced_Detail_Mode, and not at all while the Overhead_View is active; its pool lies on the Block_Aisle's centre line
    - _Requirements: 6.1_

- [x] 41. Write the outlines and names of the blocks on the floor
  - [x] 41.1 Narrow labels with `TextLabel.widthScale`
    - `packages/client/src/renderer/glyph-layout.ts`: `TextLabel` gains the optional `widthScale`, from 0.6 to 1 and 1 by default, which `labelInstances` multiplies into the `right` axis of each glyph's offset and width; the em height, which the size laws read, is unchanged (design choice 29)
    - A label without `widthScale` lays out exactly as today, so the existing glyph tests pass unchanged
    - _Requirements: 28.6_
  - [x] 41.2 Measure the em height of a label lying in any plane
    - `packages/client/src/render-model/text-size.ts`: `projectedEmPixels(camera, viewportHeightPixels, centre, up, emMetres)` projects the em segment from `centre − up × em / 2` to `centre + up × em / 2` through the same `Camera` that the draw set and picking use, so the zoom applies, and returns its length on screen (design choice 29)
    - _Requirements: 28.7, 28.8, 28.13_
  - [ ]* 41.3 Write unit tests for `widthScale` and `projectedEmPixels`
    - `packages/client/src/renderer/glyph-layout.test.ts` and `render-model/text-size.test.ts` additions: a `widthScale` of 0.6 narrows the laid-out width to 60 percent and keeps the em height; for a label that faces the camera, `projectedEmPixels` agrees with the em measure of `labelOpacityAt`; the zoom of the field of view scales it
    - _Requirements: 28.6, 28.7_
  - [x] 41.4 Lay out the outline strips and the floor names
    - New `packages/client/src/render-model/block-marks.ts` (pure): `BLOCK_OUTLINE_WIDTH` 0.1, `BLOCK_NAME_EM` 0.3, `RACK_TOP_NAME_EM` 0.28, `NAME_END_MARGIN` 0.1, `NAME_MIN_WIDTH_SCALE` 0.6, `OutlineStrip`, `BlockName`, `BlockMarkLayout`, `fitName(width, available, em)`, and `blockMarkLayout(geometry, tints, measure)` (design choice 29)
    - The strips: four per block, centred on the edges of `BlockPlacement.outline`, the two across the hall running from `outline.minX − 0.05` to `outline.maxX + 0.05` so that the corners close, in the block's `outline` tone
    - The names, in Bold at `BLOCK_NAME_EM` in the `name` tone, with the text of the Availability_Zone or `NO_AVAILABILITY_ZONE_TEXT` of `render-model/static-hall.ts`: one in the cross aisle at the first of the `crossEntries`, centred on the spine with the near edge of its em box at `outline.minZ + a`, up +z and right −x; one in each end aisle, centred along the hall on the outline, with the wall side of its em box 0.15 metres inside the outline's centre line, up toward that wall
    - The fit rule of `fitName`, with each name measured by the Bold atlas (`atlasTextMeasure`) and the place less 0.1 metres at each end
    - _Requirements: 28.1, 28.2, 28.4, 28.5, 28.6_
  - [x] 41.5 Draw the outline strips and the floor names in a block-mark layer
    - New `packages/client/src/renderer/block-mark-layer.ts`, added to `renderer/hall-renderer.ts` and rebuilt with the other layers whenever the geometry is placed again: the strips as one `InstancedMesh` of a horizontal unit quad, each instance widened by `BLOCK_MARK_AA_MARGIN` = 0.05 metres on each side, whose fragment shader writes the `outline` tone under the top shade with the line's coverage of each pixel as alpha, with the floor's `rwFloorLight` terms (pools, contact shadows, sheen) and the fog; the floor names as one Bold `TextQuads`
    - Depth and order: the strips 0.002 metres above the floor (`BLOCK_MARK_LIFT`), depth writes off, polygon offset factor and units −1, `renderOrder` after the floor; the names 0.003 metres above it with `polygonOffset` 2, after the strips; the Floor_Guide marks stay on top
    - Each mesh has an empty `raycast` and `userData.rwBlockMark`, and `pickRay` never reads the marks (Requirement 28, criterion 9)
    - The fade of Requirement 9, criterion 5 through `projectedEmPixels` and `labelOpacity`, blended over the floor as drawn by the `fadedLabel` rule of `render-model/equipment-instances.ts`, recomputed when the camera has moved more than `SIZE_LAW_SLACK`; a rebuild or a fade change marks the frame need dirty
    - _Requirements: 28.1, 28.2, 28.3, 28.4, 28.5, 28.7, 28.8, 28.9_
  - [x] 41.6 Write property test for the layout of the floor marks
    - New `packages/client/src/render-model/block-marks.property.test.ts`, over `arbZonedDataHall` and `arbGeometryOptions`, with the strip and floor-name clauses and the fit clause for the names; task 42.4 adds the Rack-top clauses to this file
    - **Property 42: The floor marks and the Rack-top texts are laid out as the criteria place them**
    - **Validates: Requirements 28.1, 28.2, 28.4, 28.5, 28.6**
  - [x] 41.7 Write property test for reading the floor names
    - New `packages/client/test/support/arb/overhead-pose.ts`: `arbOverheadPose`, any heading and floor position within the walls at the height of 30 metres and pitch −60 degrees
    - New `packages/client/src/render-model/block-marks.reading.property.test.ts`, at the Reference_Resolution, the default aisle width of 3.0 metres, and the field of view of 60 degrees, with `projectedEmPixels` from the real camera: from the Hall_Entrance pose every glyph of the cross-aisle name of the nearest block lies in the field of view at an em height of at least 7 pixels, and from each `arbOverheadPose` every name at 0.3 metres whose glyph centres lie in the lower half of the view is at least 7 pixels; task 42.5 adds the Rack-top clause
    - **Property 43: The names read from the Hall_Entrance and from above**
    - **Validates: Requirements 28.7, 28.8**
  - [x] 41.8 Extend the Decoration property to the zoned halls and the marks
    - `packages/client/src/geometry/place-hall.decoration.property.test.ts`: generate zoned halls with `arbZonedDataHall`, with the `block` Light_Fixtures among the Decoration items, and add the clause that a pointer ray meeting a Block_Mark strip, a floor name, or a Rack-top text gives the same pick as with no marks drawn, with the Overhead_View active and inactive (design choice 29)
    - **Property 2: Decoration pick-through, clearance, and difference**
    - **Validates: Requirements 1.6, 1.7, 1.8, 28.9**
  - [x] 41.9 Write unit tests for the block-mark layer
    - New `packages/client/src/renderer/block-mark-layer.test.ts`: the strip and floor-name meshes have an empty `raycast` and `userData.rwBlockMark`; their lift, depth-write, polygon-offset, and render-order settings are those of task 41.5; a geometry placed again rebuilds the instances
    - _Requirements: 28.2, 28.9_
  - [x] 41.10 Write the browser read-backs of the floor marks
    - New `packages/client/test/browser/block-marks.browser.ts`: an outline strip narrower than a pixel shows as its coverage of each pixel, as the tile joints do (Requirement 28, criterion 3 with Requirement 9, criterion 9), and the depth test hides a floor name behind a Cooling_Unit; run with `npm run test:browser --workspace=@rackwalk/client` at task 47.10
    - _Requirements: 28.3, 28.4_

- [x] 42. Tint the Rack tops and name the Rows in the Overhead_View
  - [x] 42.1 Lay out the Rack-top texts and the Rack-top colours
    - `packages/client/src/render-model/block-marks.ts`: `RackTopText`, `rackTopColours(geometry, tints)` (each Rack the `rackTop` tone of its Row's block), and `rackTopLayout(geometry, tints, measure)`: for each Row that holds Racks, two texts `${shortRowName(row.id, dataHallId)} · ${row.availabilityZone ?? NO_AVAILABILITY_ZONE_TEXT}` in Bold at `RACK_TOP_NAME_EM` in the block's `name` tone, centred along the Row on the footprint and 0.4 metres from the Row's centre line on each side, up toward the centre line, fitted by `fitName` to the footprint's length less 0.1 metres at each end; a Row without Racks gets none (design choice 30)
    - _Requirements: 28.11, 28.12, 28.14_
  - [x] 42.2 Give each frame box a second colour for the Overhead_View
    - `packages/client/src/render-model/static-hall.ts`: each instance of `rackFrameBoxes` gains `topColour`, the `rackTop` tone of `rackTopColours` for each box whose top face lies at the Rack height of 2.0 metres (the top cap and the two side panels), and its own frame tint for every other box
    - `packages/client/src/renderer/static-hall.ts`: the per-instance `topColour` attribute and the uniform `overheadTops`, set at each frame from `overheadView()` as the decoration layer sets `setOverheadView`; while it is 1, the vertex shader takes `topColour` for the +y face, under the top shade; every other face keeps the Rack_Look tint, and no draw call is added; the attribute is rewritten whenever the frame boxes are
    - _Requirements: 28.11, 28.14_
  - [x] 42.3 Draw the Rack-top texts
    - `packages/client/src/renderer/block-mark-layer.ts`: a second Bold `TextQuads` of the `rackTopLayout` texts, visible only while the Overhead_View is active, 0.002 metres above the top face with `polygonOffset` 2, with an empty `raycast` and `userData.rwBlockMark`, faded through `projectedEmPixels` over the `rackTop` tone as drawn; the Links across the top cap are drawn after it and over it
    - The Rack label on the front and rear faces of each top cap keeps its two lines, including the zone line of the Availability_Zone Color_By_Mode
    - _Requirements: 28.12, 28.13, 28.14_
  - [x] 42.4 Add the Rack-top clauses to the Property 42 test
    - `packages/client/src/render-model/block-marks.property.test.ts`: two texts per Row that holds Racks, with the text of task 42.1, on the two sides of the Cable_Tray outside its width and inside the footprint, along the Row, with up vectors toward the centre line; no other label on a top face; the fit clause for the Rack-top texts
    - **Property 42: The floor marks and the Rack-top texts are laid out as the criteria place them**
    - **Validates: Requirements 28.1, 28.2, 28.4, 28.5, 28.6, 28.12, 28.14**
  - [x] 42.5 Add the Rack-top clause to the Property 43 test
    - `packages/client/src/render-model/block-marks.reading.property.test.ts`: for each Row whose Racks lie in the lower half of the view from an `arbOverheadPose`, at least one of its two Rack-top texts has every glyph centre reached by a ray that no Cable_Tray box blocks and, at 0.28 metres, an em height of at least 7 pixels
    - **Property 43: The names read from the Hall_Entrance and from above**
    - **Validates: Requirements 28.7, 28.8, 28.13**
  - [x] 42.6 Write property test for the Rack tops of the Overhead_View
    - New `packages/client/src/render-model/static-hall.overhead-tops.property.test.ts`, over `arbZonedDataHall`, Color_By_Modes, Filters, and both states of the Overhead_View: the top faces at the Rack height take the `rackTop` tone only while the Overhead_View is active, every other face keeps the frame tint, the Equipment face colours and the Rack label lines are equal in both states, and no Rack-top text is drawn while it is inactive
    - **Property 44: The Overhead_View tints only the Rack tops**
    - **Validates: Requirements 28.11, 28.14**
  - [x] 42.7 Write unit tests for the Rack-top drawing
    - `packages/client/src/renderer/block-mark-layer.test.ts` and `renderer/static-hall.test.ts` additions: the Rack-top text mesh is visible only while the Overhead_View is active and takes no pick; `overheadTops` follows `overheadView()`; a Row of the Regional_Block shows the neutral `rackTop` tone of `REGIONAL_BLOCK_TINT` and the text `row-7 · No Availability Zone`; a Row of one Rack narrows its text to 0.6 and lowers its em height
    - _Requirements: 28.11, 28.12, 28.13_

- [x] 43. Dim the Links in the Overhead_View
  - [x] 43.1 Name the Links that keep their full strength
    - New `packages/client/src/render-model/overhead-dim.ts` (pure): `OverheadContext`, `OverheadDim`, and `overheadKeptLinks(state, context)`: the Link that is the Selected_Item, each Link with an end at a Component that is the Selected_Item or whose entity is the Selected_Item's entity (through the Links-by-Component index of the `DisplayedState`), each Link in `context.highlighted`, and each Link whose Health_State is Degraded or Critical (design choice 31)
    - _Requirements: 28.15, 28.16_
  - [x] 43.2 Dim through one tint in `linkDimTint`
    - `packages/client/src/render-model/link-instances.ts`: `linkDimTint(instance, dim, overhead?)` returns the Filter's tint where the Filter makes the Link a Dimmed_Item; otherwise, while `overhead.active` and the Link is not in `overhead.kept`, the frame tint of the Rack of the Link's first Component from `overhead.frameTintOf`; otherwise undefined. `dimSegments` scales the colour once with `dimFactorOfLinear`, so no Link is dimmed twice
    - `packages/client/src/render-model/dim.ts`: `dimSourceOf` resolves a frame tint whether or not a Filter is active, for `OverheadDim.frameTintOf`
    - _Requirements: 28.15, 28.16, 28.17_
  - [x] 43.3 Apply the Overhead_View dim in the link layer
    - `packages/client/src/renderer/link-layer.ts`: build the `OverheadDim` from `overheadView()`, `overheadKeptLinks`, and the Link keys for which `render-model/highlight-instances.ts` builds the Selected_Item highlight, an Association_Highlight, the Health_Summary highlight, the Hover_Outline, the Focus_Outline, or the See_Through_Outline; rewrite the dim of a Link's segment range, through `LinkInstanceSet.byKey`, only for the Links whose result changed, and mark the frame need dirty
    - The Cable_Trays and the Rack_Beacons read no part of `OverheadDim`; the simple lines of the Reduced_Detail_Mode take the same dimmed colours
    - _Requirements: 28.15, 28.17, 28.18, 28.19_
  - [x] 43.4 Write property test for the Links dimmed in the Overhead_View
    - New `packages/client/test/support/arb/link-highlight-context.ts`: `arbLinkHighlightContext`, a Selected_Item that is a Link, a Component, an Equipment item, or nothing, random sets of highlighted Links, a hover and a focus target, Link Health_States, and a Filter over the Equipment
    - New `packages/client/src/render-model/overhead-dim.property.test.ts`, against a plain reference of the kept set
    - **Property 45: The Links dimmed in the Overhead_View**
    - **Validates: Requirements 28.15, 28.16, 28.17, 28.18, 28.19**
  - [x] 43.5 Write unit tests for `linkDimTint` with the Overhead_View
    - `packages/client/src/render-model/link-instances.test.ts` additions: the `OverheadDim` cases (kept, not kept, Filter-dimmed and Critical, inactive); the existing Filter cases keep their results with no `OverheadDim`
    - _Requirements: 28.15, 28.16, 28.17_

- [x] 44. Outline the blocks on the Overview_Map in their tint
  - **Depends on hall-view task 27**, which draws the outlines
  - [x] 44.1 Stroke each block outline in its `name` tone
    - `packages/client/src/overlays/OverviewMap.tsx`: the outlines of `blockOutlines(geometry)` take the stroke colour `blockTintOf(block, zoneTints).name`, keeping `BLOCK_OUTLINE_DASH` and the stroke of 0.1 metres; the label chip keeps its overlay text style (design choice 32)
    - _Requirements: 28.20_
  - [x] 44.2 Write DOM tests for the outline tint
    - New `packages/client/src/overlays/OverviewMap.block-tint.test.ts` under happy-dom (`// @vitest-environment happy-dom`): each outline's stroke is its block's `name` tone, the Regional_Block's the neutral one, and the dash pattern is unchanged
    - _Requirements: 28.20_

- [x] 45. Name the block in the Position_Readout, the Guided_Walk captions, and the Legend
  - **Depends on hall-view tasks 25.7 and 25.8**
  - [x] 45.1 Name the block or the Block_Aisle at a floor point
    - `packages/client/src/overlays/position-readout-model.ts`: `BlockAt`, `blockAt(geometry, p)` (a Block_Aisle where p lies in its `rect`, with `crossing` where p also lies in its `crossing`; otherwise the block of the Row nearest p along the hall, ties to the lower block index and then the lower `indexInBlock`; null outside the bounds or without Rows), `blockText(block)` (`Zone <name>` or `No Availability Zone`), `PositionReadout.block` and `crossing`, and the place kind `block-aisle`; `placeOf` checks the Block_Aisles first; `positionReadoutText` and `positionAnnouncement` give the wording of the table in design choice 34, the block nearer the Hall_Entrance first (from `BlockAisle.between`)
    - `packages/client/src/overlays/PositionReadout.tsx` shows the new text, still within 250 milliseconds of each camera move
    - The existing readout assertions that hold today's text are restated in task 47.5
    - _Requirements: 10.14, 10.15, 10.19, 10.20_
  - [x] 45.2 Split the Guided_Walk legs at the Block_Aisles and prefix their captions
    - `packages/client/src/bench/benchmark-walk.ts`: `walkLegs(walk, geometry)` splits each walk segment where it crosses an edge of a Block_Aisle rectangle along the hall, so each leg lies within one block or one Block_Aisle; `WalkLegCaption` gains `block`, the readout's block part at the leg's start, and the caption becomes `${block}. ${legCaption(segment, row)}` (design choice 34)
    - Pass the geometry at every caller, `app/Shell.tsx` and `navigation/navigation-controller.ts` among them, and at the test call sites (`bench/benchmark-walk.test.ts`, `app/Shell.test.ts`, `navigation/navigation-controller.test.ts`) with the smallest change that compiles; task 47.6 restates their expected legs and captions
    - Under reduced motion, the Guided_Walk steps through the start of each of these legs every 6 seconds
    - _Requirements: 20.5, 20.6, 20.8_
  - [x] 45.3 Add the `block` group to the Legend
    - `packages/client/src/overlays/legend-model.ts`: `LEGEND_GROUPS` gains `block` after `aisle`; `legendModel` gains the optional `blocks` argument, in hall order, and each block gives one entry `block:<BlockId>` with the sample `{ kind: "block-mark", tint, outlineWidth: BLOCK_OUTLINE_WIDTH, floor }` from `blockTintOf` and the name of design choice 34
    - `packages/client/src/overlays/Legend.tsx`: the sample as a floor-coloured square with a border in the `outline` tone and the letters "Aa" in the `name` tone, kept in those colours under `forced-colors: active`; `app/Shell.tsx` passes the blocks of the open Data_Hall
    - _Requirements: 12.2, 12.4, 12.6, 23.3_
  - [x] 45.4 Write property test for naming the block
    - New `packages/client/test/support/arb/floor-point.ts`: `arbFloorPoint`, points inside the bounds weighted toward the Block_Aisles, their crossings, and the outer and end aisles
    - New `packages/client/src/overlays/position-readout-model.blocks.property.test.ts`, over `arbZonedDataHall` and `arbFloorPoint`, with the plain reference of Property 47 for the nearest Row, and over `walkLegs(benchmarkWalk(geometry, state), geometry)` for the legs
    - **Property 47: The Position_Readout and the Guided_Walk name the block**
    - **Validates: Requirements 10.14, 10.19, 10.20, 20.6**
  - [x] 45.5 Extend the Legend property to the blocks
    - `packages/client/src/overlays/legend-model.property.test.ts`: generate the blocks of zoned halls; the reference near its line 526 gains the `block` group after `aisle`, with exactly one Block_Mark entry per block in hall order, whose sample tint is `blockTintOf` of that block and whose name contains the block's name; the group order of lines 443 to 454 gains `block`
    - **Property 20: The Legend equals the drawable cues**
    - **Validates: Requirements 4.14, 12.2, 12.3, 12.4, 12.5, 12.6**
  - [x] 45.6 Write DOM tests for the Legend sample
    - `packages/client/src/overlays/Legend.test.ts` additions under happy-dom: each block's sample has the floor colour, the border in the `outline` tone, and "Aa" in the `name` tone, with its text name; the colours stay under `forced-colors: active`
    - _Requirements: 12.2, 12.6, 23.3_

- [x] 46. Keep the zone-block marks in the Reduced_Detail_Mode and follow the block geometry
  - [x] 46.1 Keep the three zone-block rows of the Reduced_Detail_Mode table
    - `packages/client/src/render-model/draw-set.ts` and the block-mark layer: no `ReducedDetailRow` for the Block_Marks, the Block_Tint on the Rack tops with the Row and zone names, or the Links dimmed in the Overhead_View; the block-mark layer and `linkDimTint` read no `reducedDetail` flag, and the strips take the floor's `LIGHTING` terms, which the mode sets to 0 (design choice 35)
    - `packages/client/src/renderer/reduced-detail.test.ts` additions: with the mode on and off, the instance data of the strips, the floor names, the Rack-top tint, and the Link dims are equal
    - _Requirements: 27.6_
  - [x] 46.2 Check that the marks add a fixed number of draw calls
    - `packages/client/test/browser/draw-calls.browser.ts`: add two zoned halls with the same declarations, one with four times the blocks and Rows of the other, and check the same number of draw calls per frame, at most 200, with the Overhead_View active and inactive; run at task 47.10
    - _Requirements: 27.5_
  - [x] 46.3 Check what follows the block geometry without a change
    - Confirm, against the block geometry, that the door stands at `entrance.position.x`, the Arrival_Transition starts behind it, the walls, ceiling, and floor cover `bounds`, `lighting.ts` builds the pools and contact shadows from the fixtures and footprints, the Guided_Walk path is the Benchmark_Walk of the new geometry, the Floor_Guide and the animated moves search the new obstacles, the Overhead_View clamp reads `bounds`, and the beacon sight lines need no new blocker for the marks (Property 5 runs on the zoned generators of hall-view task 25.4); change a module only where it still assumes two columns (design choice 35; decisions item 61)
    - New `packages/client/src/navigation/pick.block-marks.test.ts`: a click on a floor name or an outline strip returns the floor point beneath, and walking to it follows the Floor_Guide
    - _Requirements: 2.13, 15.10, 28.9_
  - [x] 46.4 Place zone blocks in the `all` benchmark profile
    - `packages/backend/bench/support/scale-hall.ts`: confirm that the `all` profile of task 34.1 places five Zone_Blocks and the Regional_Block (design, "Performance: the benchmark"; decisions item 47), and give its Rows five Availability_Zones and some Rows without one where it does not; `packages/backend/test/scale-hall-profile.test.ts` checks the zone counts
    - _Requirements: 27.1_

- [x] 47. Update the existing tests and baselines that hold today's classing, readout, captions, and Legend groups
  - Each sub-task runs after the hall-view task 28 sub-task that changes the same file, restates only the expectations that this amendment changes, and never weakens an assertion to make it pass. New cases for the new functions sit with their feature tasks: `link-instances.test.ts` (task 43.5), `legend-model.property.test.ts` (task 45.5), and the zoned clause of `place-hall.decoration.property.test.ts` (task 41.8)
  - [x] 47.1 Leave the column fields to hall-view
    - `packages/client/src/geometry/place-hall.test.ts` (the bounds, cross aisle, `column`, and footprints near lines 85 to 91), `geometry/place-hall.validity.property.test.ts` (the `column` and `indexInColumn` order, lines 215 to 226), and `test/low-equipment-visible.preservation.property.test.ts` (`column` and `indexInColumn`, lines 743 and 744) change to `block`, `side`, `indexInBlock`, and `indexOnSide` under hall-view tasks 24.4, 28.1, and 28.4. Confirm that those changes are in place and that no assertion of this spec in these files still reads `column` or `indexInColumn`; change nothing else here
    - _Requirements: 5.14_
  - [x] 47.2 Restate the room test
    - `packages/client/src/geometry/place-hall.room.test.ts`: the Cooling_Unit end from `side` in place of `placement.column` (line 134), where hall-view task 28.1 has not already changed it; the expected Cold_Aisles, Hot_Aisles, and aisle signs (lines 152 to 170) computed again for the blocks with `temperatureAisleKind`; and a new example with two zones whose Block_Aisle has neither a temperature aisle nor a sign, but has its two `block` Light_Fixtures
    - _Requirements: 5.2, 5.4, 5.14, 6.1_
  - [x] 47.3 Restate the Decoration and sight-line tests
    - `packages/client/src/geometry/place-hall.decoration.property.test.ts` (the Decoration boxes of `temperatureAisles` and `aisleSigns`, lines 154 to 161, and the empty Decoration fixture, lines 197 to 199) and `geometry/beacons.decoration.test.ts` (lines 77 to 81 and 185): over zoned halls, with the `block` Light_Fixtures among the Decoration items and the empty fixture gaining `blockAisles`
    - _Requirements: 1.7, 1.8, 5.13_
  - [x] 47.4 Restate the decoration layer test
    - `packages/client/src/renderer/decoration-layer.test.ts` (the Decoration fixture with a cold and a hot aisle, lines 45 to 58): add a Block_Aisle floor piece and check that it stays the plain tile without a tint or perforation
    - _Requirements: 5.2, 5.3_
  - [x] 47.5 Restate the readout tests
    - `packages/client/src/overlays/position-readout-model.test.ts` (lines 39 to 78) and `overlays/PositionReadout.test.ts` (lines 112 to 120): the expected texts gain the block part, such as `region-1 · Zone zone-a · Cold aisle between row-1 and row-2`, and new cases cover a side part of a Block_Aisle, its crossing with the cross aisle, the Regional_Block, and the point outside the bounds, with the wording of design choice 34
    - _Requirements: 10.14, 10.15, 10.19, 10.20_
  - [x] 47.6 Restate the walk and caption tests
    - `packages/client/src/bench/benchmark-walk.test.ts` (lines 388 to 429), `app/Shell.test.ts` (line 548), and `navigation/navigation-controller.test.ts` (line 1054): the expected legs gain the split at each Block_Aisle and the captions the block prefix, such as `Zone us-east-1a. Cross aisle beside row-1: …`
    - _Requirements: 20.6, 20.8_
  - [x] 47.7 Restate the Legend unit test
    - `packages/client/src/overlays/legend-model.test.ts` (line 148): the group list gains `block` after `aisle`, and a hall with two zones and Rows without a zone lists three Block_Mark entries in hall order
    - _Requirements: 12.2, 12.4_
  - [x] 47.8 Check the low-equipment digest baseline, recorded once with hall-view
    - `packages/client/test/support/low-equipment-baseline.json` is recorded once, by hall-view task 28.6, after the changes of both specs; this amendment adds nothing to it (design, "The zone-block tests"). Finish tasks 38 to 46 before hall-view task 28.6 runs, so that its one record covers them
    - Run `test/low-equipment-visible.preservation.property.test.ts` once without `RACKWALK_RECORD_BASELINE`. A pass ends this sub-task, and the file stays as hall-view task 28.6 left it
    - Where cases fail, inspect them before anything is recorded, and never accept a new digest unchecked: print the canonical JSON (`test/support/digest.ts`) of several failing cases of each group from the commit after hall-view task 28.6 and from the current code, and diff the two. A difference that this amendment does not explain is a defect; fix it in the code and do not record it. The only difference this amendment can explain is a Decoration change of `temperatureAisleKind` (task 39.1) where hall-view task 25.1 classed an aisle another way; for that, ask the user, and record once with `RACKWALK_RECORD_BASELINE=1` for that one test file, review the JSON diff (same seed, only the noted case IDs changed), and extend the `about` text to name hall-polish task 47.8. That record is then the last re-record of the file; no later task of either spec records it again
    - _Requirements: 5.14_
  - [x] 47.9 Check the component-labels digest baseline
    - `packages/client/test/support/component-labels-baseline.json`: run `test/component-labels-and-markers.preservation.property.test.ts` once without the variable. Its face-layout constants are per face, and this amendment changes no face, so it must pass with the file as hall-view task 28.7 left it. A failure is a defect in this amendment's code; fix the code and do not record
    - _Requirements: 28.9_
  - [x] 47.10 Run the browser suites once
    - Where the Playwright browsers are installed, run `npm run test:browser --workspace=@rackwalk/client` once, never in watch mode, with `block-marks.browser.ts` of task 41.10 and the zoned cases of `draw-calls.browser.ts` of task 46.2; the camera poses of the other suites are hall-view task 28.8's. If a suite compares images, inspect each changed image and accept only differences that the Block_Marks, the Rack-top tint, or the Overhead_View dim explain; never update an image unchecked
    - _Requirements: 27.5, 28.3_

- [x] 48. Final checkpoint - Ensure all tests pass after the zone blocks
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, never in watch mode. Ensure all tests pass, ask the user if questions arise.

### The additions of 2026-12-03

Tasks 49 to 68 build Requirements 29 to 46, the criteria of `requirements.md` changed in place (decisions item 92), decisions items 63 to 110, and `design.md`, "The additions of 2026-12-03": design choices 36 to 50, the amended design choice 11, and Properties 48 to 62. The order follows the design: the contract default and the backend re-placement first, then the hall geometry (the 1.0-metre Rack, the Rack_Core, the side width W, and the Camera_Body), then the pure face core (the Mono font, `face-design.ts`, `text-window.ts`, the Kind_Tag reserved areas, the Type_Code and the Zone_Label), then the Face_Designs of the client parts and their painting into the shared texture array, then the Power_Button, the camera-side highlights, the signs and overlays, the Legend, and the benchmark.

**Open decisions.** Four items of `decisions.md` propose wording for other specs or the product context and wait for the user (design, "The additions of 2026-12-03"). No task edits another spec or `.kiro/steering/`. A task that depends on an open item builds what the item proposes, as the design is written, and says so:

| Item | What it proposes | Tasks that depend on it |
|---|---|---|
| 87 | VM_Slots_Per_Rack default 30 in the product context | 50 |
| 88 | hall-view Requirement 11, criteria 20 to 22: each side sized for the longest Row | 53 |
| 89 | hall-view Requirement 2, criterion 3: the Camera_Body | 54.1 |
| 90 | bugfix `component-labels-and-marker-overlap`, criteria 2.4 and 2.5: the reserved areas of the Face_Designs | 57 |

If the user rejects one of these items, stop the tasks that depend on it and ask how to proceed.

**Baselines.** The additions move Equipment, faces, and Components on purpose, so `packages/client/test/support/low-equipment-baseline.json` and `component-labels-baseline.json` are recorded again by tasks 51.2, 53.4, and 57.2, each after the change that it names. Task 47.8 called its record the last one for the zone-block amendment; these additions change the geometry again, as decisions items 93, 94, and 90 state. Each record is preceded by a run without `RACKWALK_RECORD_BASELINE`, a print and diff of the canonical JSON of several failing cases of each group, and a `git diff` that shows only the entries that the change explains; a difference that the change does not explain is a defect, which is fixed in the code and not recorded. Each record extends the baseline's `about` text with the task number.

- [x] 49. Check the open decisions items of the additions
  - Read the status of items 87 to 90 in `.kiro/specs/hall-polish/decisions.md`. For each item that the user has confirmed or rejected, note the answer in the task summary; for each item still open, note which of tasks 50, 53, 54.1, and 57 build its proposed wording
  - Where an item is rejected, stop and ask the user how the dependent tasks change before they run
  - Edit no other spec and nothing in `.kiro/steering/`
  - _Requirements: none directly; this gates tasks 50, 53, 54.1, and 57 (decisions items 87 to 90)_

- [x] 50. Default VM_Racks to 30 Rack_Slots and re-place on a slot-count change
  - **Depends on open decisions item 87** for the product-context wording; the code change follows Requirement 40, criterion 1 as written
  - [x] 50.1 Change the VM_Slots_Per_Rack default in the contract
    - `packages/contract/src/schemas/backend-config.ts`: `CORE_SETTING_RANGES.vmSlotsPerRack.default` from 40 to 30; the range stays 1 to 48; `hostSlotsPerRack` stays 20 and the declared slot counts of Network_Rack, Generic_Rack, and Storage_Rack stay 40 (design choice 40; decisions item 75). `packages/backend/src/extensions/compute.ts` reads the default for the VM_Rack's `declaredSlotCount`, so it follows without its own change
    - `packages/contract/src/schemas/backend-config.test.ts`: the `vmSlotsPerRack: 40` fixtures that test the default and the range row expect 30; fixtures that set 40 explicitly stay
    - Run the backend and client suites once and update only the tests whose expected Rack counts or VM_Server face heights come from the default (0.041 metres becomes 0.056 metres where a test asserts it); the backend layout-option arbitraries of `packages/backend/test/support/arb/` read `CORE_SETTING_RANGES` and follow; `arb-layout.test.ts` and the 40-slot halls of `packages/client/test/support/fixed-hall.ts`, `hall-patterns.browser.ts`, `keyboard-focus.browser.ts`, `overview-map-model.test.ts`, and `announcements.test.ts` stay valid as data and keep 40
    - _Requirements: 40.1, 40.2_
  - [x] 50.2 Keep the example configuration explicit
    - `packages/backend/config/example.simulated.json` pins `"vmSlotsPerRack": 40`. Keep the explicit 40, as the design states, so that the example's behaviour does not change with the default, and update its comment to say that 30 is now the default and that removing the line gives VM_Racks of 30 Rack_Slots
    - _Requirements: 40.1_
  - [x] 50.3 Re-place within a Rack once when its Rack_Slot count changes
    - `packages/backend/src/layout/map-layout.ts`: compare each kept Rack's Rack_Slot count in the Previous_Layout with the count in effect for its Rack_Kind; where they differ, first re-place each VM_Server above the new count by hall-model Requirement 3, criterion 23 and skip and record each Layout_Definition entry above it by criterion 31, then re-place the Rack's remaining non-Layout_Definition Equipment within the Rack, one by one in the order of their previous first Rack_Slots, each in the free run first in the Middle_Out_Order of the new count (`layout/middle-out.ts`), keeping every item in its Rack and every Rack in its Row and position; a Rack whose count is unchanged is not touched (design choice 40; decisions item 74)
    - `packages/backend/src/administration/records.ts`: the `re-placed` record of task 24.5 also names the Rack and the old and new counts for this trigger
    - The re-placement happens once per slot-count change, because the mapping stores the new count with the Layout; a mapping failure leaves the stored Layout unchanged (Error Handling)
    - _Requirements: 24.5, 24.6, 40.3_
  - [ ]* 50.4 Write property test for the re-placement at 30 Rack_Slots
    - `packages/backend/src/layout/map-layout.slot-count.property.test.ts`, over stored Layouts mapped at 40 Rack_Slots per VM_Rack and mapped again at 30, with `arbInventory`, `arbLayoutDefinition`, and the new `arbSlotCountChange` (40 to 30 and other changes) in `packages/backend/test/support/arb/layout.ts`
    - **Property 59: The re-placement at 30 Rack_Slots keeps Racks and Rows**
    - **Validates: Requirements 40.4, 24.5, 24.6**
  - [ ]* 50.5 Write unit tests for the slot-count re-placement
    - `packages/backend/src/layout/map-layout.test.ts` additions: a 40-slot VM_Rack mapped at 30 re-places its items around the middle and records it once; a VM_Server in Rack_Slot 35 is placed again; a Layout_Definition entry in Rack_Slot 35 is skipped and recorded; an unchanged count re-places nothing; mapping the result again changes nothing
    - _Requirements: 24.6, 40.3_

- [x] 51. Make the Racks 1.0 metre deep
  - [x] 51.1 Change the Rack depth in the hall geometry
    - `packages/client/src/geometry/place-hall.ts`: `RACK_DEPTH` from 1.2 to 1.0; each Equipment box 1.0 − 2 × 0.016 = 0.968 metres deep; the Row pitch on one side of one block 1.0 metre plus the aisle width; the Cooling_Unit as deep across the Row as the Row's 1.0-metre band, with `COOLING_UNIT_LENGTH` along the Row unchanged; the rear fittings fit unchanged; the run of a Link across the top cap to the tray's edge becomes 0.3 metres (design choices 9, 11 amended, and 39; decisions item 93)
    - `packages/client/src/render-model/block-marks.ts`: the Rack-top text strips of `rackTopLayout` lie between the Cable_Tray's edge and the Rack's front or rear edge, 0.3 metres wide, so each text at 0.28 metres leaves 10 millimetres at each edge (Requirement 39, criterion 6)
    - `packages/client/src/render-model/static-hall.ts`: the sight-line comment in the header gives the crossings of 2.06 metres at the narrowest aisle and 2.24 metres at the default, and the Block_Aisle figures of design choice 39
    - _Requirements: 39.1, 39.2, 39.3, 39.4, 39.6_
  - [x] 51.2 Update the tests and baselines that hold the 1.2-metre depth
    - `packages/client/src/geometry/place-hall.test.ts` (footprints such as `[14.4, 3, 15.6, 4.2]`, obstacle `[6, 1.2, 7.2, 2.4]`, the Row pitch and depth expectations), `geometry/place-hall.validity.property.test.ts` (`rectDepthZ(fp) === RACK_DEPTH`), `geometry/place-hall.scale.test.ts` (`expectedDepth` with `RACK_DEPTH + a` and the bound "at most 129.3 m deep"), `geometry/place-hall.room.test.ts`, `navigation/pick.test.ts`, `navigation/floor-guide.test.ts` (`o.maxZ - o.minZ ≈ RACK_DEPTH`), `geometry/beacons.test.ts` and `geometry/beacons.decoration.test.ts` (the rear-face z of 4.2 and the viewpoint arithmetic), `render-model/block-marks.property.test.ts` (the Rack-top strip clause of Property 42), and `test/low-equipment-visible.preservation.property.test.ts` (`RACK_DEPTH` in the standoff): restate each expectation from the new depth; never weaken an assertion
    - Re-record `low-equipment-baseline.json` and `component-labels-baseline.json` with `RACKWALK_RECORD_BASELINE=1`, as the "Baselines" paragraph above states, so that only the entries that the depth moves change
    - _Requirements: 39.1, 39.5_
  - [ ]* 51.3 Write property test for the invariants with the 1.0-metre Rack
    - `packages/client/src/geometry/place-hall.depth.property.test.ts`, over `arbDataHallLayout`, `arbZonedDataHall`, `arbLinkSet`, and `arbGeometryOptions`, with the beacon sight-line check of `geometry/beacons.ts` and the route containment of `geometry/link-route.ts`
    - **Property 58: The invariants hold with the 1.0 m Rack**
    - **Validates: Requirements 39.5**

- [x] 52. Close each Rack with a Rack_Core
  - [x] 52.1 Add the Rack_Core to the geometry and end picks at it
    - `packages/client/src/geometry/place-hall.ts`: `RackPlacement.core`, a box across the width between the posts and the height of the Rack_Slots, from the front planes to the rear planes of the Rack's Equipment boxes and Blanking_Panels; `geometry/re-place-hall.ts` carries it (design choice 41)
    - `packages/client/src/navigation/pick.ts`: a ray that enters the opening between the posts and misses every Equipment face ends at the Rack_Core, which picks the Rack and hides what lies behind it; a pick through other Decoration still passes to the Hall_Item behind it (Requirement 1, criterion 6, amended)
    - `packages/client/src/overlays/palette.ts`: `HALL_COLOURS.rackCore`, darker than the Blanking_Panel's luminance of 0.0201 and every Equipment face, and at least 20 in CIEDE2000 from each Health_State colour, with the measured figures in the comment; task 60.4 draws it
    - _Requirements: 1.6, 1.8, 38.1, 38.2, 38.3, 38.4_
  - [ ]* 52.2 Write property test for the solid Rack
    - `packages/client/src/navigation/pick.rack-core.property.test.ts`, over generated Layouts with empty Rack_Slots and `arbCamera` poses, with rays aimed at the gaps around units, and the colour clause over `HALL_COLOURS.rackCore` against every Equipment face colour and the Blanking_Panel with `onScreenColour`
    - **Property 57: A Rack reads as solid**
    - **Validates: Requirements 38.2, 38.4**

- [x] 53. Size each side of the hall for its longest Row
  - **Depends on open decisions item 88** (hall-view Requirement 11, criteria 20 to 22): built as the item proposes and design choice 48 states
  - [x] 53.1 Compute W and the Free_Rack_Positions in the geometry
    - `packages/client/src/geometry/place-hall.ts`: `W = max(5, ceil(longestRow / 5) × 5)` replaces `R = max(racksPerRow, longest)` in the side width `S = a + COOLING_UNIT_LENGTH + W × RACK_WIDTH`; the cross aisle, the walls, the Hall_Entrance, the door, the Light_Fixtures, the Cable_Trays, the block outlines, the Overview_Map, and the Benchmark_Walk read `S` and `W` from the one geometry; `Decoration` gains the outlines of the Free_Rack_Positions of each Row that holds Racks, from the outer face of its Cooling_Unit outward, one Rack footprint for each position up to the lesser of W and the Racks_Per_Row in effect (design choice 48; decisions items 80, 81, and 108)
    - `packages/client/src/geometry/re-place-hall.ts`: carry W and the outlines, report `frameMoved` when W changes, and keep `rePlaceHall` equal to `placeHall`
    - _Requirements: 44.1, 44.2, 44.5, 44.7_
  - [x] 53.2 Keep the camera's place when W changes
    - `packages/client/src/navigation/navigation-controller.ts` and `navigation/viewpoint-history.ts`: on `frameMoved` with a change of W, move the camera and each pose of the Viewpoint_History across the hall by the distance that the cross aisle moved, then keep the Camera_Body of task 54.1; a View_Link written before the change still opens and clamps its pose (Requirement 18, criterion 4)
    - _Requirements: 44.8_
  - [x] 53.3 Draw the outlines of the Free_Rack_Positions
    - `packages/client/src/renderer/decoration-layer.ts`: one instanced floor-outline mesh drawn from its coverage of each pixel, with no pick, no tooltip, no highlight, and no focus; `overlays/palette.ts`: the outline colour at an On_Screen_Contrast of 1.1 to 1.3 against the floor tile as drawn and at least 20 in CIEDE2000 from each Health_State colour, with the measured figures in the comment
    - _Requirements: 44.5, 44.6_
  - [x] 53.4 Update the tests and baselines that hold the 15.6-metre side and the 33.6-metre hall
    - `packages/client/src/geometry/place-hall.test.ts` (`[0, 0, 33.6, …]`, `crossAisle [15.6, …]`, and the W = 5 case), `geometry/place-hall.scale.test.ts` (`width(g) ≈ 33.6`, `side ≈ 33.6`), `geometry/re-place-hall.test.ts` (the side-narrowing case), and `geometry/beacons.test.ts` (the comment "S = 3 + 0.6 + 0.6 × 20 = 15.6" and its arithmetic): restate from W; the scale target keeps W = 20, so its 15.6 and 33.6 stay where the test uses a Row of 20 Racks
    - Re-record the entries of `low-equipment-baseline.json` that W moves, as the "Baselines" paragraph above states
    - _Requirements: 44.1, 44.3_
  - [ ]* 53.5 Write property test for the side width
    - `packages/client/src/geometry/place-hall.side-width.property.test.ts`, over `arbDataHallLayout` and `arbZonedDataHall` with Rows of 0 to 50 Racks, and generated Racks added to one Row
    - **Property 61: The hall side fits the longest Row in steps of five**
    - **Validates: Requirements 44.3, 44.4**
  - [ ]* 53.6 Write unit tests for the outlines and the camera shift
    - `packages/client/src/renderer/decoration-layer.test.ts` additions: the outline mesh takes no pick and draws one outline per Free_Rack_Position; `navigation/navigation-controller.test.ts` additions: a change of W from 5 to 10 moves the camera and the Viewpoint_History by 3.0 metres across the hall and keeps the Camera_Body
    - _Requirements: 44.5, 44.6, 44.8_

- [x] 54. Keep the Camera_Body and land clicks at a safe pose
  - [x] 54.1 Keep the Camera_Body in every camera position
    - **Depends on open decisions item 89** (hall-view Requirement 2, criterion 3)
    - `packages/client/src/geometry/place-hall.ts` (`isWalkable`, `clampToWalkable`) and `navigation/navigation-controller.ts`: keep the camera's floor position at least 0.3 metres from every Rack footprint, Cooling_Unit, and wall in every walk, turn, animated move, clamp, Guided_Walk, View_Link pose, and the pose after leaving the Overhead_View; the panel-facing poses of `navigation/face-panel.ts`, the Hall_Entrance, and `navigation/floor-guide.ts` keep it as well (design choice 49)
    - Update the tests that place the camera nearer than 0.3 metres to a footprint, among them `navigation/navigation-controller.test.ts`, `navigation/floor-guide.test.ts`, and `navigation/navigation-controller.ease.property.test.ts`, without weakening an assertion
    - _Requirements: 45.1_
  - [x] 54.2 Implement the reach, the floor test, and the landing pose
    - New `packages/client/src/navigation/landing.ts` (pure): `CLICK_REACH` 20 metres along the floor, and `landingPose(geometry, clicked, heading)`, the point of the Walkable_Area nearest the clicked point that keeps from every Rack footprint, Cooling_Unit, and wall the lesser of 1.0 metre and half the width of its aisle, taking the wider aisle where two meet, with a deterministic tie-break, level, with the heading kept (decisions items 82, 83, and 109)
    - `packages/client/src/navigation/pick.ts`: `pickFloor` counts a floor point only where the floor and its marks (tiles, aisle tints and perforation, Block_Marks, Floor_Guide, Free_Rack_Position outlines, Landing_Mark) are the first surface the ray meets, and returns none for a ray that first meets other Decoration, a Rack_Frame, a Rack_Core, or a Blanking_Panel; `pickRay` still passes Decoration to a Hall_Item behind it
    - _Requirements: 1.6, 45.2, 45.3, 45.4, 45.5, 45.6_
  - [ ]* 54.3 Write property test for the landing pose
    - `packages/client/src/navigation/landing.property.test.ts`, with the new `arbClickTarget` in `packages/client/test/support/arb/click-target.ts` (floor points, points beyond 20 metres, Decoration, Racks, and Blanking_Panels) over `arbDataHallLayout`, `arbZonedDataHall`, and camera poses
    - **Property 62: A click lands at a safe pose**
    - **Validates: Requirements 45.9**
  - [x] 54.4 Walk to the landing pose and draw the Landing_Mark
    - `packages/client/src/input/input-controller.ts`: `walkToFloorPoint` walks only to a point that `pickFloor` and `CLICK_REACH` allow, to `landingPose`, along the Floor_Guide path that keeps the Camera_Body; a click that walks nowhere records no Viewpoint_History pose; the zoom keeps the camera's position (Requirement 45, criterion 10)
    - New `packages/client/src/renderer/landing-mark-layer.ts`, added to `renderer/hall-renderer.ts`: the Landing_Mark at the end point of the walk, not the clicked point, while the pointer rests on a walkable floor point with no button held, from the next frame (it marks the frame need dirty), removed when the pointer leaves such a point; no pick, no tooltip, no highlight, no focus, no animation under reduced motion, and kept in the Reduced_Detail_Mode
    - _Requirements: 15.10, 45.2, 45.4, 45.7, 45.8, 45.10_
  - [ ]* 54.5 Write unit tests for the click and the Landing_Mark
    - `packages/client/src/input/input-controller.test.ts` and `renderer/landing-mark-layer.test.ts` additions: a click on a Cooling_Unit or a Blanking_Panel walks nowhere and records no pose; a click 25 metres away walks nowhere; a click by a Rack face lands 1.0 metre from it in a 3.0-metre aisle and 0.6 metres in a 1.2-metre aisle; the Landing_Mark shows the same pose that the click reaches and leaves with the pointer; `navigation/pick.block-marks.test.ts` restates its walk to the landing pose
    - _Requirements: 45.2, 45.4, 45.5, 45.7, 45.8_

- [x] 55. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, never in watch mode. Ensure all tests pass, ask the user if questions arise.

- [x] 56. Bundle IBM Plex Mono and build the pure face core
  - [x] 56.1 Add IBM Plex Mono and its atlas
    - `packages/client/package.json`: `@fontsource/ibm-plex-mono` under `dependencies`, at the version that `npm view @fontsource/ibm-plex-mono version` gives (the design found 5.3.0), because files in `src/` import its woff2 as Vite asset URLs; its `LICENSE` states the SIL Open Font License 1.1, which allows bundling, and the module comment of `renderer/fonts.ts` records that; run `npm install` once so that `package-lock.json` records it
    - `packages/client/src/renderer/fonts.ts`: the Latin woff2 of IBM Plex Mono Medium as one more `FontFace`, loaded before the atlases with the three Plex Sans weights; where it fails, the Mono atlas uses `system-ui, sans-serif` with one client-log entry (Error Handling)
    - `packages/client/src/renderer/glyph-atlas.ts`: a fourth atlas (Mono) with its own `TextQuads` mesh, one draw call, built like the Medium and Bold atlases
    - `packages/client/test/support/generate-font-metrics.ts`, run once with `node`: add the Plex Mono advance table to `render-model/font-metrics.ts` (every glyph 0.600 em)
    - `packages/client/test/page-markup.test.ts` additions: the Mono asset URL names no other origin
    - _Requirements: 1.1, 9.1, 29.4_
  - [x] 56.2 Lay out the Face_Design zones and the size table
    - New `packages/client/src/render-model/face-design.ts` (pure): the zones of Requirement 29, criterion 2 (6, 14, 140, 210, 90, 14, 6 millimetres from the viewer's left), `faceSize(part, h)` with the shares, smallest, and largest sizes of the table of Requirement 30, the face-local rectangle of each part for a face height h (the Control_Zone with 2-millimetre margins and 6-millimetre gaps), `faceGivesWay(h)` with the leave-out order of Requirement 30, criterion 4, the vertical gradient at an On_Screen_Contrast of 1.05 to 1.15 measured with `onScreenContrast`, and `faceDesignKey(appearanceId, variant)` (design choice 36)
    - The module names no kind and no field; the parts are given by the appearance that calls it
    - _Requirements: 29.2, 29.3, 29.7, 30.1, 30.2, 30.3, 30.4_
  - [ ]* 56.3 Write property test for the size table
    - `packages/client/src/render-model/face-design.size.property.test.ts`, with the new `arbFaceHeight` (33.5 millimetres to 1.796 metres) in `packages/client/test/support/arb/face.ts`, over every part of the table
    - **Property 49: The size table holds every part between its bounds**
    - **Validates: Requirements 30.1, 30.2, 30.3, 30.5**
  - [x] 56.4 Fit, scroll, and light the Text_Windows
    - New `packages/client/src/render-model/text-window.ts` (pure): `fitText(text, window, em, measure)` (the whole text, or a leading ellipsis that keeps the end), `scrollStep(text, window, em, elapsedMs, measure)` (the start for 1.0 second, one code point every 250 milliseconds, a pause of 1.5 seconds at the end, whole code points only), and `litItems(pointer, focus, selected)`, at most three Equipment items (design choice 37; decisions items 70 and 97)
    - _Requirements: 31.1, 31.2, 31.3, 31.4, 31.6, 31.7, 31.15_
  - [ ]* 56.5 Write property test for the Text_Windows
    - `packages/client/src/render-model/text-window.property.test.ts`, over generated names, field values, and Type_Codes (empty, one code point, long, astral and combining code points), `arbFaceHeight`, and generated pointer, focus, and selection states, with the Mono metrics of `font-metrics.ts`
    - **Property 50: Every face text stays in its Text_Window**
    - **Validates: Requirements 31.5, 31.7, 31.15**
  - [ ]* 56.6 Write unit tests for the font loading and the face core
    - `packages/client/src/renderer/fonts.test.ts` additions: the atlases build only after the Mono face has loaded, and a failed Mono load gives the fallback stack and one log entry; `render-model/face-design.test.ts` and `render-model/text-window.test.ts`: on the 56-millimetre face the name is 23.5 millimetres and the symbol 15.1 millimetres; the Control_Zone holds 78.2 millimetres at 56 millimetres and 88 millimetres at the largest sizes; `web-server-production-01` keeps its end; the scroll timing with a fake clock
    - _Requirements: 29.4, 30.3, 31.4, 31.6_

- [x] 57. Replace the 80-millimetre marker band with the Kind_Tag
  - **Depends on open decisions item 90** (bugfix `component-labels-and-marker-overlap`, criteria 2.4 and 2.5): built to the proposed wording
  - [x] 57.1 Reserve the zones and the Kind_Tag from the Component_Area
    - `packages/client/src/geometry/face-layout.ts`: drop `MARKER_BAND_WIDTH`, `MARKER_HEIGHT_SHARE`, `MARKER_TEXT_MAX_HEIGHT`, `bandU`, and `markerTextU`; keep `LABEL_CENTRE_SHARE` and `LABEL_FULL_SIZE_LENGTH` only for rear Component labels; place the Kind_Tag plate at the left end of the Pattern_Zone from `face-design.ts`; the front Component_Area is the Pattern_Zone right of the Kind_Tag, or the whole Pattern_Zone without one, and the rear Component_Area the part of the rear face that the Status_LED with its icon, the Kind_Tag plate, and the Type_Accent leave free (design choice 46)
    - `packages/client/src/render-model/face-furniture.ts`: reserve every zone, Text_Window, Kind_Tag, Status_LED, Power_Button, Quantity_Gauge, and Type_Accent from the Component_Area; `faceContentOf` stays the one kind-name comparison (Requirement 1, criterion 3)
    - `packages/client/src/render-model/equipment-instances.ts`: drop the band quad of `MARKER_BAND_WIDTH` and `MARKER_COLOUR`
    - _Requirements: 29.6, 29.12, 29.13, 32.1, 32.2, 32.3, 32.7_
  - [x] 57.2 Update the tests and baselines that hold the band and the old reserved areas
    - `packages/client/src/geometry/face-layout.test.ts` (the `bandU ± 0.04` and `markerTextU` expectations), `render-model/face-furniture.test.ts`, `render-model/equipment-instances.test.ts` (the band quad), and the bugfix property tests `geometry/face-layout.area.property.test.ts` and `test/component-labels-and-markers.property.test.ts` with its preservation test: restate each from the Kind_Tag reserved areas, keeping each property's meaning (Requirement 32, criterion 8); recompute the measured case of the bugfix (today the Component_Area from u = −0.081 to 0.288 metres on a VM_Server face of a 40-slot VM_Rack) from the Face_Design
    - Re-record `component-labels-baseline.json` and the Component-dependent entries of `low-equipment-baseline.json` (`RACKWALK_RECORD_BASELINE=components`), as the "Baselines" paragraph above states
    - _Requirements: 29.13, 32.8_
  - [ ]* 57.3 Write property test for the Face_Design zones
    - `packages/client/src/render-model/face-furniture.zones.property.test.ts`, over the Face_Designs that the Compute, Network, and Generic client parts register (task 59) and fixture appearances with front and rear Components, `arbFaceHeight`, and generated Components on both faces
    - **Property 48: Face_Design zones hold at every face height**
    - **Validates: Requirements 29.13, 29.15, 32.8**

- [x] 58. Derive the Type_Codes, the Type_Accents, and the Zone_Labels
  - [x] 58.1 Implement the Type_Code, the Name_Stem, and the Type_Accent
    - New `packages/client/src/render-model/type-code.ts` (pure): the table of Requirement 35 compared without regard to letter case, `typeCode(providerType)` with the derivation of Requirement 35, criteria 3 and 4 and the fallbacks RES and STO, `nameStem(name)` of criterion 9, and `typeAccentIndex(key)`, the 32-bit FNV-1a of the UTF-8 bytes (offset basis 2166136261, prime 16777619) modulo the palette size, the key lower-cased by the Unicode default case conversion; the palette is the 12 colours of `AVAILABILITY_ZONE_TINTS` (design choice 44; decisions items 78, 79, 101, and 102)
    - The table restates the provider types, because the client does not import `@rackwalk/extension-generic`, as `extensions/generic/resource-categories.ts` does
    - _Requirements: 35.1, 35.2, 35.3, 35.4, 35.7, 35.8, 35.9, 35.11, 35.14_
  - [ ]* 58.2 Write property test for the Type_Code
    - `packages/client/src/render-model/type-code.code.property.test.ts`, with the new `arbProviderType` in `packages/client/test/support/arb/face.ts` (the table's types in random letter case, `service:resource` forms, `Microsoft.` forms, symbol-only and empty strings, and strings that derive VM, SW, or VSW)
    - **Property 54: The Type_Code is a short safe code**
    - **Validates: Requirements 35.5**
  - [ ]* 58.3 Write property test for the Type_Accent
    - `packages/client/src/render-model/type-code.accent.property.test.ts`, with the new `arbEntityName` (digit-only names, names with trailing runs of digits and separators, non-ASCII names) and `arbProviderType`, with `ciede2000` and `HEALTH_COLOURS` for the palette clause
    - **Property 55: The Type_Accent is stable and keeps its distance**
    - **Validates: Requirements 35.7, 35.10, 35.11**
  - [x] 58.4 Form the Zone_Label
    - New `packages/client/src/render-model/zone-label.ts` (pure): `zoneLabel(regionName, zoneName)`, `<Region> zone <name>` for a zone name of ASCII digits only and the name otherwise, the statement of hall-view Requirement 1, criterion 3 for a Row without a zone, and `breakZoneLabel(label, measure, width)`, the two-line break at the space or hyphen nearest the middle with the em heights of Requirement 41, criteria 2, 3, and 5 (design choice 45; decisions items 68 and 105)
    - _Requirements: 41.1, 41.2, 41.3, 41.5, 41.8, 41.9_
  - [ ]* 58.5 Write unit tests for the codes and the labels
    - `packages/client/src/render-model/type-code.test.ts`: `ec2:volume` gives EBS, `Microsoft.Web/sites` APP, `Microsoft.Foo/barBazQux` BBQ, `vm` derives VMX; `web-01` and `web01` give the Name_Stem `web`, `web-01a` keeps `web-01a`, `2024` keeps `2024`; `render-model/zone-label.test.ts`: `westeurope` and `2` give `westeurope zone 2`, `us-east-1a` stays, and a long label breaks at the hyphen nearest the middle
    - _Requirements: 35.3, 35.4, 35.9, 41.1, 41.2_

- [x] 59. Give each client part its Face_Designs
  - [x] 59.1 Describe the Compute Face_Designs
    - `packages/client/src/extensions/compute/appearances.ts`: `compute-host-server` with a Pattern_Zone of drive bays, each with an outline, a handle bar, and a neutral light; `compute-vm-server` with vent slits right of the Kind_Tag VM, the Power_Button in the Control_Zone (drawn by task 62), and the Type_Accent; the gauges move to the lower Name_Zone line; the CPU activity gauge stays (Requirement 37, criterion 13); the band marker is removed (design choices 36 and 46)
    - _Requirements: 29.1, 29.5, 29.8, 29.9, 29.11, 32.1, 35.6, 37.13_
  - [x] 59.2 Describe the Switch Face_Design and its variants
    - `packages/client/src/extensions/network/appearances.ts`: `network-switch` with two rows of sixteen ports with link lights and two uplink slots, Kind_Tag SW; a subnet variant (dashed ports without lights, one uplink slot, Kind_Tag VSW with SUBNET) and a virtual-network variant (eight wide dashed uplink slots, Kind_Tag VSW with VNET), keyed on the `represents` field as `shapeVariants`/`faceVariant` with their own Face_Design keys; no Power_Button on any Switch_Equipment; the band marker and `VIRTUAL_SWITCH_MARKER_VARIANT`'s band are replaced by the Kind_Tag (design choice 43; decisions items 67 and 100)
    - _Requirements: 29.10, 32.2, 34.1, 34.2, 34.3, 34.5, 34.6_
  - [x] 59.3 Describe the Sealed_Units and drop the disk shelf
    - `packages/client/src/extensions/generic/appearances.ts`: the generic-unit and generic-storage-unit appearances as Sealed_Units with the ten flat patterns of Requirement 33 keyed by Resource_Category, the Resource_Category_Icon and the provider-type Text_Window on the lower Name_Zone line, the Type_Code on the Kind_Tag, a single Kind_Tag border on Generic_Equipment and a double one on Storage_Equipment on both faces; drop `DISK_SHELF_VARIANT`, `DISK_SHELF_BADGE`, `DISK_SHELF_SLEDS`, `GENERIC_BADGE`, and the band markers `GENERIC_MARKER` and `GENERIC_STORAGE_MARKER` (design choice 42; decisions item 99)
    - _Requirements: 3.4, 3.5, 33.1, 33.2, 33.3, 33.5, 33.6, 35.1, 35.6_
  - [x] 59.4 Update the appearance tests that hold the band markers and the disk shelf
    - `extensions/compute/appearances.test.ts`, `extensions/network/appearances.test.ts`, `extensions/generic/appearances.test.ts`, the three `three-appearances.test.ts` files, `render-model/face-furniture.shapes.property.test.ts` (Property 6 over the new Face_Designs), and the generic-resources example tests of the client: restate them for the Face_Designs, the ten patterns, the Switch variants, and the Kind_Tag borders; the disk-shelf cases become cases of the storage pattern
    - _Requirements: 3.4, 3.5, 3.8, 33.5_
  - [ ]* 59.5 Write property test for the Pattern_Zone tones and the Face_Design differences
    - `packages/client/src/render-model/face-design.tones.property.test.ts`, over the Face_Designs of the three client parts, with `onScreenColour`, `onScreenContrast`, and the 6-metre region test of Requirement 3, criterion 8 over the face-local layout of `face-design.ts`
    - **Property 51: Pattern-zone tones and Face_Design differences**
    - **Validates: Requirements 3.8, 32.4, 33.4**
  - [ ]* 59.6 Write property test for the Sealed_Units
    - `packages/client/src/extensions/generic/appearances.sealed.property.test.ts`, over generated Generic_Resources and Storage_Resources with `arbProviderType`
    - **Property 52: Sealed_Units share a Face_Design and keep the storage border**
    - **Validates: Requirements 33.5, 33.6**
  - [ ]* 59.7 Write property test for the Switch variants
    - `packages/client/src/extensions/network/appearances.variants.property.test.ts`, over the three Switch Face_Designs and their text-free Pattern_Zone regions
    - **Property 53: The Switch variants differ beyond text**
    - **Validates: Requirements 34.4**

- [x] 60. Paint the Face_Designs once and draw the face parts
  - [x] 60.1 Paint each Face_Design into a shared texture array
    - New `packages/client/src/renderer/face-paint.ts`: one layer of a mipmapped `THREE.DataArrayTexture` per Face_Design key, painted with a 2D canvas from the face-local layout of `face-design.ts` (rack ears and screw, zone backgrounds and gradient, Pattern_Zone pattern and painted relief, Kind_Tag plate), with its normal map in a second layer; the mip levels built with the box filter of `glyph-atlas.ts`; the layer count depends on the registered appearances and variants only; a layer that fails to paint falls back to the plain unit face with one client-log entry (design choices 36 and 41; Error Handling)
    - _Requirements: 29.1, 29.2, 29.3, 29.14, 38.5_
  - [x] 60.2 Draw the faces from their layers with their instanced marks
    - `packages/client/src/renderer/equipment-layer.ts` and `render-model/equipment-instances.ts`: the plate instance gains `faceLayer`; the names in the Mono `TextQuads` at the em height of the size table through `fitText`; the Kind_Tag letters, the Status_LED with its icon in the Control_Zone, the gauges on the lower Name_Zone line, and the Type_Accent as instanced marks (the Type_Accent from its coverage with no minimum pixel size, in its palette colour in every Color_By_Mode and dimmed with its item); the Pattern_Zone and Kind_Tag plate at least 2 pixels while the Status_LED is drawn; the Control_Zone darker than the Name_Zone and the Pattern_Zone average; in the Reduced_Detail_Mode the server and Switch Pattern_Zone details drawn as the layer's average tone; one draw call per face style
    - _Requirements: 29.4, 29.5, 29.7, 29.14, 30.1, 32.5, 32.6, 35.12, 35.13, 35.14_
  - [x] 60.3 Add the Relief_Highlight
    - `packages/client/src/renderer/lighting.ts` and the face shader of `equipment-layer.ts`: the Relief_Highlight from the Light_Fixture positions and the normal-map layer, strongest where the normal bisects the directions to the camera and a Light_Fixture, full to 3 metres and none from 6 metres, in the `LIGHTING` block so that Base_Lighting and the Reduced_Detail_Mode drop it; the Status_LED keeps 3:1 with it (design choice 41; decisions item 104)
    - _Requirements: 38.6, 38.7, 38.8, 38.9_
  - [x] 60.4 Draw the Rack_Core
    - `packages/client/src/render-model/static-hall.ts` and `renderer/static-hall.ts`: the Rack_Core of `RackPlacement.core` in `HALL_COLOURS.rackCore` (task 52.1) as one more instance of the frame box mesh, so no draw call is added
    - _Requirements: 38.1, 38.3_
  - [x] 60.5 Light and scroll the Text_Windows
    - `packages/client/src/renderer/equipment-layer.ts`: the backlight as a per-instance flag for the items of `litItems`, at about CIELAB L* 48 with the figures of Requirement 31, criteria 12 and 13 measured with `labOf`, `ciede2000`, and `onScreenContrast` and recorded in `overlays/palette.ts`; the scroll of `scrollStep` for lit items, not under reduced motion, back to the cut form in the next frame when an item is no longer lit, with no live-region announcement; kept in the Reduced_Detail_Mode
    - `packages/client/src/perf/frame-need.ts` and `perf/detector-feed.ts`: the animation `text-scroll`, which wants a frame only at each scroll step, and whose spans the detector feed treats as hidden time (Requirement 46, criterion 6)
    - _Requirements: 31.6, 31.8, 31.9, 31.10, 31.11, 31.12, 31.13, 31.16, 46.6_
  - [ ]* 60.6 Write unit tests for the painting and the face parts
    - `packages/client/src/renderer/face-paint.test.ts`: the layer count is the same for halls of 10 and 10,000 Equipment items, two units of one Face_Design share a layer, a paint failure gives the plain face and one log entry; `renderer/equipment-layer.test.ts` and `renderer/reduced-detail.test.ts` additions: the Reduced_Detail_Mode draws Pattern_Zone details as the average tone and leaves out the Relief_Highlight; `renderer/hall-renderer.frame-loop.test.ts` additions: a scrolling name draws a frame every 250 milliseconds and none between, and does not trigger the low-frame-rate offer
    - _Requirements: 29.14, 31.6, 38.9, 46.3, 46.6_
  - [x] 60.7 Write the browser read-backs of the Face_Designs
    - New `packages/client/test/browser/face-designs.browser.ts`: a painted layer draws within one 8-bit step of the layout of `face-design.ts` under Base_Lighting; the Relief_Highlight moves with the camera and is absent under Base_Lighting and in the Reduced_Detail_Mode; the Rack_Core hides what lies behind a Rack through a slot gap; Mono names drawn from mip levels 1 to 3 show no ink of neighbouring glyphs; the Mono table of `font-metrics.ts` matches `measureText` with the loaded font within 0.5 percent
    - _Requirements: 29.3, 38.2, 38.7, 38.8, 9.9_

- [x] 61. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, then `npm run test:browser --workspace=@rackwalk/client` once, never in watch mode. Ensure all tests pass, ask the user if questions arise.

- [x] 62. Add the Power_Button
  - [x] 62.1 Implement the Power_Button logic
    - New `packages/client/src/render-model/power-button.ts` (pure): `activityStep(cpuUtilization, stale)` (step 1 for 0 to 30 percent and where no activity is read or the read is stale, step 2 for 40 to 60, step 3 for 70 to 100), `ringForm(displayedPowerState, activityStep)` (Lit, Dim, or Pending), `powerButtonAction(state, vmKey, context, withinInteraction)` (`power-on`, `power-off` through the Confirmation_Dialog, `open-panel`, or `select`, with the Permitted permission determined within the last 5 minutes), the pick-target rectangle of Requirement 36, criterion 2, and the four ring brightnesses (neutral, chroma at most 4, rising with neighbours at least 1.25:1 and Dim to step 1 at least 1.4:1, at least 20 from each Health_State colour and dimmer than each) with their figures measured and recorded (design choice 38; decisions items 63, 64, 77, and 103)
    - The displayed Power_State is the one that `withPendingOverlay` already gives the Front_Panel, so the button adds no state
    - _Requirements: 36.2, 36.3, 36.4, 36.5, 36.6, 36.12, 37.3, 37.7, 37.8, 37.10, 37.11_
  - [ ]* 62.2 Write property test for the Ring_Form
    - `packages/client/src/render-model/power-button.property.test.ts`, with the new `arbDisplayedPowerState` and `arbActivityValues` in `packages/client/test/support/arb/face.ts`, over `arbDisplayedState` with accepted Operations, with `onScreenContrast` for the brightness clause
    - **Property 56: The Power_Button Ring_Form follows the displayed Power_State**
    - **Validates: Requirements 36.12, 37.10, 37.12**
  - [x] 62.3 Pick and press the Power_Button
    - `packages/client/src/navigation/pick.ts`: test the pick target of a VM_Server's front face before the general face pick; `packages/client/src/input/input-controller.ts`: route a press through `powerButtonAction` to the same Operation_Service request as the Front_Panel controls, keep the Selected_Item, put the Front_Panel in Interactive_Mode for `open-panel`, and treat a press beyond Interaction_Distance as a press on the face
    - The Front_Panel's Operation controls put the Power_Button first in the focus order, and Enter on it acts as a pointer press within Interaction_Distance; the live region announces the action taken; the VM_Server tooltip gains the action line ("Power on web-01", "Power off web-01", "Open the front panel of web-01") with the activity statement where it applies; no Power_Button on Host_Servers, Switch_Equipment, or Sealed_Units
    - _Requirements: 36.2, 36.3, 36.4, 36.5, 36.6, 36.7, 36.9, 36.10, 36.11, 36.16, 37.8_
  - [x] 62.4 Draw the cap, the ring, the symbol, the press form, and the pulse
    - `packages/client/src/renderer/equipment-layer.ts`: the cap with the Power_Indicator symbol of the one shared table (`POWER_INDICATORS`, `POWER_SYMBOL_SHAPES`) faded from 7 to 4 pixels, the ring in its Ring_Form at the size of the size table at every distance, the press form (darker at 85 percent for 200 milliseconds, or darker at full diameter under reduced motion), the Pending pulse of four 250-millisecond levels, and under reduced motion a still ring of eight lit segments; the Pending pulse within 500 milliseconds of acceptance in every client that views the Data_Hall, the Ring_Form changing only at a change of the displayed Power_State or Activity_Step
    - `packages/client/src/perf/frame-need.ts` and `perf/detector-feed.ts`: the animation `power-pulse`, which wants a frame only at each level, with its spans as hidden time for the detector
    - _Requirements: 36.1, 36.8, 36.13, 36.14, 36.15, 37.1, 37.2, 37.4, 37.5, 37.6, 37.9, 46.6_
  - [ ]* 62.5 Write unit and DOM tests for the Power_Button
    - `packages/client/src/input/input-controller.test.ts`, `overlays/FrontPanel` tests, and `renderer/hall-renderer.frame-loop.test.ts` additions with a fake clock: a press on a Stopped VM with Power_On Permitted requests Power_On without a dialog; a press on a Running VM opens the Confirmation_Dialog for Power_Off; no Cloud_Identity, a Refused, Unknown, or stale permission, or a Pending VM opens the Front_Panel; a press beyond Interaction_Distance selects the unit; the selection is kept; the announcement and the tooltip line; Enter in the Front_Panel; the ring shows the reported Power_State while the dialog is open and after a refusal; the pulse draws only at its steps
    - _Requirements: 36.3, 36.4, 36.5, 36.6, 36.7, 36.9, 36.10, 36.11, 36.14, 37.5, 46.6_

- [x] 63. Draw highlights on the camera side, one outline for each unit
  - [x] 63.1 Choose the Camera_Side_Face and the one outline
    - New `packages/client/src/render-model/camera-side.ts` (pure): `cameraSideFace(equipment, cameraPosition)` by the plane halfway between the item's faces, and `outlineFor(item, pointer, focus, keyboardFocusVisible, selected)` with the rule of Requirement 43, criterion 2 (heavier Selected_Item highlight, Selected_Item highlight, Focus_Outline, Hover_Outline, or none) (design choice 47; decisions items 73, 76, 106, and 107)
    - _Requirements: 42.1, 42.2, 43.2_
  - [ ]* 63.2 Write property test for the camera-side outline
    - `packages/client/src/render-model/camera-side.property.test.ts`, over generated Layouts, `arbCamera` poses, highlighted Equipment items, and pointer, focus, Keyboard_Focus_Visible, and selection states, with a plain reference of the hidden outline points that counts only parts outside the item's own Rack
    - **Property 60: One camera-side outline, see-through only where truly hidden**
    - **Validates: Requirements 42.4, 43.6**
  - [x] 63.3 Draw the highlights on the Camera_Side_Face with pixel dashes and smooth lines
    - `packages/client/src/render-model/highlight-instances.ts` and `renderer/highlight-layer.ts`: the Selected_Item highlight, the Association_Highlights, the Selected_Group_Entity member highlights, and the Health_Summary highlight of an Equipment item on its Camera_Side_Face only (`only: "front" | "rear"`), chosen at each frame; the See_Through_Outline only where a part of the Data_Hall other than the item's own Rack (its Rack_Frame, Rack_Core, Blanking_Panels, and other Equipment) hides the outline, as the own-Rack test of design choice 47 gives it; Components and Links keep their See_Through_Outline through their Rack; every dash and gap at least 3 pixels by a per-segment scale as `linkPatternScale` does; every line at least 1.5 pixels, drawn from its coverage at its edges, rim, dash ends, and corners, joined without a notch or overlap in both modes; the heavier Selected_Item highlight with lines of at least 5 pixels; the Association, member, and Health_Summary highlights and the Change_Pulse still drawn beside the one outline
    - _Requirements: 13.9, 42.1, 42.3, 42.5, 42.6, 42.7, 42.8, 42.9, 43.3, 43.5_
  - [x] 63.4 Track Keyboard_Focus_Visible
    - `packages/client/src/input/input-controller.ts`: set Keyboard_Focus_Visible on Tab, Shift with Tab, Enter, Space, the face-the-other-panel key, and the Focus_Switch_Key into the Hall_View; clear it on a pointer press over the Hall_View; a click moves keyboard focus to the face and the Focus_Outline or heavier highlight shows at the next such key; the highlight layer reads `outlineFor`
    - _Requirements: 10.1, 10.2, 43.1, 43.4_
  - [ ]* 63.5 Write unit and browser tests for the highlights
    - `packages/client/src/render-model/highlight-instances.test.ts`, `renderer/highlight-layer.test.ts`, and `input/input-controller.test.ts` additions: a clicked unit carries one outline; Tab shows the Focus_Outline and the heavier highlight on a focused Selected_Item; the Camera_Side_Face flips at the halfway plane; dashes stay at least 3 pixels at 20 metres; `test/browser/see-through.browser.ts` additions: a selected unit in plain view shows no dashed line, and a highlighted rear Component still shows through its Rack from the front aisle
    - _Requirements: 42.4, 42.5, 42.6, 43.1, 43.2, 43.3, 43.4_

- [x] 64. Put the Zone_Label before the Row number
  - [x] 64.1 Rewrite the Row signs and the aisle signs
    - `packages/client/src/render-model/static-hall.ts`: the Row sign's large line is the Zone_Label at 150 millimetres, or two lines from `breakZoneLabel` at 90 to 120 millimetres, and its small line the Short_Row_Name at 80 millimetres, swapping the roles of `ROW_SIGN_TITLE_EM_HEIGHT` and `ROW_SIGN_ZONE_EM_HEIGHT` and growing `ROW_SIGN_HEIGHT` to about 0.46 metres, its top below the 1.9-metre Cooling_Unit; `renderer/decoration-layer.ts`: each aisle sign gains a line of the Zone_Label at 70 millimetres (down to 50, then cut at its start) below "Cold aisle" or "Hot aisle" and the Short_Row_Names on a line below it at 70 millimetres, the plate growing to about 0.40 metres
    - Update `render-model/static-hall.labels.test.ts` (the `title.text === shortRowName` and `title.height === ROW_SIGN_TITLE_EM_HEIGHT` expectations) and `renderer/decoration-layer.test.ts` (the aisle-sign em heights) for the new lines
    - _Requirements: 5.4, 9.4, 41.2, 41.3, 41.4, 41.5_
  - [x] 64.2 Show the Zone_Label in the overlays and the names
    - `packages/client/src/overlays/position-readout-model.ts`, `overlays/PositionReadout.tsx`, `overlays/NotificationCenter.tsx` with `overlays/overlay-text.ts`, the top-cap zone line of `render-model/static-hall.ts`, the block names of `render-model/block-marks.ts`, `overlays/legend-model.ts`, and the captions of `bench/benchmark-walk.ts`: the Zone_Label beside each Short_Row_Name and in place of each zone name shown to a person; `blockText` writes the Zone_Label alone where it already holds "zone", so no text reads "Zone westeurope zone 2"; identifiers, Short_Row_Names, Short_Rack_Names, the Rack label, search, the stored Layout, and Layout_Definition files stay as they are
    - Update `overlays/position-readout-model.test.ts`, `overlays/PositionReadout.test.ts`, the NotificationCenter tests, `render-model/block-marks.property.test.ts` where it states the text, `bench/benchmark-walk.test.ts` (the captions), and `overlays/legend-model.test.ts` for the Zone_Label
    - _Requirements: 10.14, 11.8, 41.6, 41.7, 41.8, 41.9_
  - [ ]* 64.3 Write unit tests for the Zone_Label in signs and overlays
    - `packages/client/src/render-model/static-hall.labels.test.ts` and `overlays/position-readout-model.test.ts` additions: a Row of zone `2` in `westeurope` has the sign `westeurope zone 2` over `row-3`; a long Zone_Label breaks over two lines and cuts at its start below 90 millimetres; an aisle sign names the zone once; a Row without a zone shows the statement of hall-view Requirement 1, criterion 3
    - _Requirements: 41.1, 41.2, 41.3, 41.4, 41.6, 41.8_

- [x] 65. List the new cues in the Legend
  - [x] 65.1 Add the entries of the additions to the Legend model and panel
    - `packages/client/src/overlays/legend-model.ts` and `overlays/Legend.tsx`: each face marker as its Pattern_Zone with its Kind_Tag, the ten flat patterns with their Resource_Category names, the single and double Kind_Tag borders, the Switch variants, the Power_State symbols with the Ring_Forms and the three Activity_Steps, the Type_Accent palette with one line that one colour means one provider type or one Name_Stem, the Type_Code rule without each type, the heavier Selected_Item highlight, the Free_Rack_Position outline, and the Landing_Mark, each drawn from the table entry that the Hall_Renderer draws from (design choice 50)
    - _Requirements: 46.1, 46.2_
  - [ ]* 65.2 Extend the Legend property to the additions
    - `packages/client/src/overlays/legend-model.property.test.ts`: the reference gains the entries of task 65.1 from the Face_Design keys, the pattern table, the Power_Button table, the palette, and the highlight styles
    - **Property 20: The Legend equals the drawable cues**
    - **Validates: Requirements 12.4, 12.5, 46.1, 46.2**

- [x] 66. Apply the Reduced_Detail_Mode table and measure the additions
  - [x] 66.1 Apply the table of Requirement 46
    - `packages/client/src/render-model/draw-set.ts` and the layers: a `ReducedDetailRow` for the Pattern_Zone details of servers and Switches (drawn as the average tone) and for the Relief_Highlight (left out), each with a bench-only switch in `RenderSettings` as task 14.4 gives the other rows; every other effect of Requirements 29 to 45 kept and reading no `reducedDetail` flag
    - `packages/client/src/renderer/reduced-detail.test.ts` additions: with the mode on, each row of the table is drawn as it states; with the mode off, every effect is drawn
    - _Requirements: 3.11, 32.6, 46.3_
  - [x] 66.2 Run the `all` profile at 30 Rack_Slots and report the Rack counts
    - `packages/backend/bench/support/scale-hall.ts`: the `all` profile reads VM_Slots_Per_Rack at its new default of 30; `packages/backend/bench/client/benchmark-walk.walk.ts` and `packages/client/src/bench/bench-mode.ts`: report the count of Racks of each Rack_Kind with the frame rates, and the slowest 60-second window with each row of the table of Requirement 46 turned off one at a time, with every effect of Requirements 29 to 45 drawn; the report fails on a bound of Requirement 27, criteria 2 to 5 unless `RACKWALK_BENCH_REPORT_ONLY` is set
    - _Requirements: 40.5, 40.6, 46.4, 46.5_
  - [x] 66.3 Check that the Face_Designs keep the draw calls fixed
    - `packages/client/test/browser/draw-calls.browser.ts`: two halls with the same declarations and Face_Designs, one with four times the Equipment of the other, VM_Racks at 30 Rack_Slots, draw the same number of draw calls per frame, at most 200, with the Power_Buttons, Kind_Tags, Type_Accents, Rack_Cores, and Free_Rack_Position outlines drawn
    - _Requirements: 27.5, 29.14, 38.3_
  - [ ]* 66.4 Write unit tests for the `all` profile at 30 Rack_Slots
    - `packages/backend/test/scale-hall-profile.test.ts` additions: the `all` profile places 20,000 VMs in about 667 VM_Racks, the other Rack_Kinds keep their counts, and the other profiles are unchanged
    - _Requirements: 40.5_

- [x] 67. Run the benchmarks once and record the results of the additions
  - Build the client, then run `npm run bench:client` and `npm run bench` once each with `RACKWALK_BENCH_PROFILE=all`, never in watch mode; on a machine below the Reference_Hardware set `RACKWALK_BENCH_REPORT_ONLY` and say so in the record
  - Record the reports (each 60-second window, the slowest, every Reduced_Detail row of Requirements 27 and 46, the Rack counts of each Rack_Kind, the navigable time, the update time, the draw calls, the browser, the GPU renderer string, and the machine) in a new `.kiro/specs/hall-polish/benchmark-results.md`, so that no other spec's folder is edited; the user decides whether to copy them into `.kiro/specs/hall-view/rendering-spike.md` beside the results of task 35. Report any bound that is not met to the user instead of changing a bound
  - _Requirements: 40.5, 40.6, 46.4, 46.5_

- [x] 68. Final checkpoint - Ensure all tests pass after the additions of 2026-12-03
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, then `npm run test:browser --workspace=@rackwalk/client` once, never in watch mode. Ensure all tests pass, ask the user if questions arise.

### The default aisle width of 2.0 metres (2026-12-03)

Tasks 69 to 71 build decisions items 111 to 115 and `design.md`, "The default aisle width of 2.0 m (2026-12-03)": design choice 51, the amended figures of design choices 29, 39, and 48, and the amended Property 43.

**Open decisions.** Three items of `decisions.md` wait for the user. No task edits another spec or `.kiro/steering/`. A task that depends on an open item builds its recommended option A, as the design is written, and says so:

| Item | What it proposes | Tasks that depend on it |
|---|---|---|
| 112 | bugfix `low-equipment-not-visible`, criteria 2.1 and 2.2: the whole Rack face in a view tilted down by 15 degrees | 70.4 |
| 113 | the Hall_Entrance pose tilted down by 12 degrees, with bugfix criterion 3.13 | 70.2, 70.4 |
| 114 | hall-view Requirement 11, criterion 8: the Block_Aisle of 3.0 metres at the default | 70.1 |

If the user rejects one of these items or chooses another option, stop the tasks that depend on it and ask how to proceed.

- [x] 69. Check the open decisions items of the aisle width
  - Read the status of items 112 to 114 in `.kiro/specs/hall-polish/decisions.md`. For each item that the user has decided, note the answer and the option in the task summary; for each item still open, note which of tasks 70.1, 70.2, and 70.4 build its option A
  - Where an item is rejected or decided for another option, stop and ask the user how the dependent tasks change before they run
  - Edit no other spec and nothing in `.kiro/steering/`
  - _Requirements: none directly; this gates tasks 70.1, 70.2, and 70.4 (decisions items 112 to 114)_

- [x] 70. Make the default aisle 2.0 metres wide
  - [x] 70.1 Change the default aisle width in the hall geometry
    - **Depends on open decisions item 114** for the hall-view wording; the code change follows Requirement 39, criterion 2 as written
    - `packages/client/src/geometry/place-hall.ts`: `DEFAULT_AISLE_WIDTH` from 3.0 to 2.0, with `MIN_AISLE_WIDTH` 1.2, the cross aisle 2.4, and `BLOCK_AISLE_FACTOR` 1.5 unchanged; the doc comment states the user decision of 2026-12-03 and the tilted view of decisions item 112 in place of the 2.77-metre reason, and the header states the 2.0-metre default (design choice 51; decisions item 111)
    - The comments that give 3.0-metre figures: `navigation/face-panel.ts` (the standoff 1.0 metre and the aim at Rack_Slot 1 of about −56 degrees), `bench/benchmark-walk.ts` (the front-aisle line 1.0 metre from the footprints), and the sight-line header of `render-model/static-hall.ts` (2.17 metres at the default aisle and 2.24 metres at the default Block_Aisle, 2.06 and 2.15 metres at the narrowest)
    - _Requirements: 39.2, 39.5_
  - [x] 70.2 Tilt the Hall_Entrance pose down
    - **Depends on open decisions item 113**, option A
    - `packages/client/src/geometry/place-hall.ts`: a new `ENTRANCE_PITCH` of −12 degrees (−π / 15), and the entrance pose built with it in place of pitch 0; `re-place-hall.ts` reuses it as before; opening a Data_Hall from the Hall_Selector or a search result, and the end of the Arrival_Transition in `app/bootstrap.ts`, put the camera in that pose; the Benchmark_Walk and the pose after leaving the Overhead_View stay level (design choice 51)
    - _Requirements: 28.7, 10.8_
  - [x] 70.3 Update the tests that hold the 3.0-metre figures
    - Geometry: `packages/client/src/geometry/place-hall.test.ts` (`expect(DEFAULT_AISLE_WIDTH).toBe(3)`, the end aisle `3 + 0.6 × (5 − r)`, the aisle depths 4.5 and 3, S = 6.6 and 9.6, and the z spans of the default-option case) and `geometry/place-hall.scale.test.ts` (the header's bound of 123.5 metres becomes 92.0 metres)
    - Beacons: `geometry/beacons.test.ts` (the default-aisle comments, the footprint, aisle, and Block_Aisle z ranges of its two fixed halls, and the viewpoint at 0.5 + 0.75 a); `geometry/beacons.decoration.test.ts` keeps its explicit `aisleWidth: 4.5`
    - Block_Marks: `render-model/block-marks.test.ts` (the Rack-top text z and the outline positions) and `render-model/block-marks.reading.property.test.ts` (Property 43 at 2.0 metres from the Hall_Entrance pose of task 70.2)
    - Floor_Guide, landing, and Camera_Body: `navigation/floor-guide.test.ts`, `navigation/landing.test.ts` (the default case of 3.0 metres becomes 2.0, landing on the centre line), `navigation/pick.test.ts` (the camera positions fixed at z = 3.0 in a default aisle), `navigation/face-panel.test.ts`, `navigation/navigation-controller.test.ts` (the Hall_Entrance pose), and `test/camera-body.test.ts` (the widths `[1.2, 3]` gain the default 2.0)
    - Benchmark_Walk: `bench/benchmark-walk.test.ts` and `bench/benchmark-walk.blocks.test.ts` (`describe.each([3, 1.2])` runs at the default 2.0 and at 1.2)
    - Position_Readout: `overlays/position-readout-model.test.ts` and `position-readout-model.blocks.property.test.ts`, where a floor point fixed in metres no longer lies in the place it names
    - `test/support/arb/geometry.ts`: `arbWidth(DEFAULT_AISLE_WIDTH, 3)` keeps drawing widths from the new default up to 3
    - Run the client suite once and restate each failing expectation from the new default; never weaken an assertion. A failure that the narrower aisle does not explain is a defect, which is fixed in the code
    - **Property 43: The names read from the Hall_Entrance and from above**
    - _Requirements: 28.2, 28.4, 28.7, 39.2, 39.5, 44.1, 44.2, 45.5, 45.9_
  - [x] 70.4 Restate the bugfix tests of the low Equipment
    - **Depends on open decisions items 112 and 113**, option A of each
    - `packages/client/test/low-equipment-visible.property.test.ts`, part (a): `MIN_FARTHEST_DISTANCE` from 2.8 to 1.6, and the level check `lowestVisible(d, 0) ≤ 0` with the face's bottom and top in the level view becomes the same check in a view pitched −15 degrees from `dMax`, with the Rack top at 2.0 metres also in view; the header names decisions item 112. Part (b) and the draw path keep their assertions
    - `packages/client/test/low-equipment-visible.preservation.property.test.ts`: the two checks "the Hall_Entrance is level" expect `ENTRANCE_PITCH` (decisions item 113), the Benchmark_Walk poses stay level, and the aisle-width arbitrary `constantFrom(MIN_AISLE_WIDTH, 3, 0.6)` gains 2
    - _Requirements: 39.2, 28.7_
  - [x] 70.5 Re-record the baselines for the 2.0-metre aisle
    - Re-record `packages/client/test/support/low-equipment-baseline.json` and `component-labels-baseline.json` with `RACKWALK_RECORD_BASELINE=1`, as the "Baselines" paragraph before task 49 states, so that only the entries that the narrower aisle moves change; extend each baseline's `about` text with task 70.5
    - _Requirements: 39.2_
  - [ ]* 70.6 Write unit tests for the 2.0-metre default
    - `packages/client/src/geometry/place-hall.test.ts` additions: with the default options the aisle is 2.0 metres, the Row pitch on one side of one block 3.0 metres, the Block_Aisle 3.0 metres, the end aisle at least 2.0 metres, a side at W = 5 of 5.6 metres, and the Hall_Entrance 1.0 metre from the near wall with `ENTRANCE_PITCH`; an explicit width below 1.2 metres is still raised to 1.2
    - `packages/client/src/navigation/face-panel.test.ts` additions: the standoff is 1.0 metre with the default options, and the aim at Rack_Slot 1 of a 30-slot VM_Rack is about −56 degrees, within ±60 degrees and within Interaction_Distance
    - _Requirements: 39.2, 28.7_

- [x] 71. Checkpoint - Ensure all tests pass after the 2.0-metre aisle
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, then `npm run test:browser --workspace=@rackwalk/client` once, never in watch mode. Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP: only the example tests of the shading model (task 2.5), of the glyph-atlas packer (task 12.4), of the Block_Aisle fixture drawing (task 40.3), and of `widthScale` and `projectedEmPixels` (task 41.3), which no criterion needs, because the properties and the browser tests prove the same facts. Every property test of the design and every test that proves a criterion is required, including the unit, DOM, integration, and browser tests.
- Each property test implements one design property, runs at least 100 fast-check iterations through the shared `vitest.setup.ts`, sits next to the source file it covers as `<name>.<topic>.property.test.ts` (or in the package's `test/` folder where it covers several modules), and is tagged `Feature: hall-polish, Property {number}: {property text}`. Properties 1 to 26, 28, 30, 31, and 38 to 47 are client tests; Properties 27, 29, and 32 to 37 are backend tests, because the client cannot import the backend.
- Pure client modules (`a11y/colour.ts`, `render-model/shading.ts`, `quantity.ts`, `color-by.ts`, `short-names.ts`, `text-size.ts`, `font-metrics.ts`, `change-pulse.ts`, the geometry, `navigation/floor-guide.ts`, `off-screen.ts`, `viewpoint-history.ts`, `selection/filter.ts`, `overlays/legend-model.ts`, `view-link.ts`, `position-readout-model.ts`, and `perf/frame-need.ts` and `detector-feed.ts`) import neither `three` nor the DOM, and no non-test `src/` file imports `vitest`, `fast-check`, `happy-dom`, `axe-core`, or `opentype.js`.
- DOM tests are `*.test.ts` files with a `// @vitest-environment happy-dom` docblock. Browser tests are `test/browser/**/*.browser.ts`, run by `npm run test:browser --workspace=@rackwalk/client`, which `npm test` does not run; the checkpoints after the renderer, the overlays, and the client wiring run it once.
- Shared arbitraries and fixtures go in each package's `test/support/`: in the client `arb/hall-palette.ts`, `arb/client-parts.ts`, `arb/links.ts`, `arb/frame-events.ts`, `arb/view-link.ts`, and `arb/notifications.ts`, and the font-metrics generator; in the backend `arb/activity.ts`, `arb/console-link.ts`, and the additions to `arb/settings.ts`, `arb/declarations.ts`, and `arb/layout.ts`.
- New dependencies are declared in the package that imports them: `@fontsource/ibm-plex-sans` (dependencies) and `opentype.js` (devDependencies) in `@rackwalk/client`; `@aws-sdk/client-cloudwatch` and the Azure metrics client (dependencies) in `@rackwalk/backend`. `@vitest/browser-playwright`, `playwright`, and `axe-core` are already devDependencies of `@rackwalk/client`. Each install runs `npm install` once, so that `package-lock.json` records it.
- Tasks 6.3 and 7.4 re-record the baselines of bugfixes `low-equipment-not-visible` and `component-labels-and-marker-overlap` on purpose, as decisions item 16 states; no other task re-records a baseline.
- The Fallback_View, the cost of each resource, the relationships of Generic_Resources, and shapes taller than their Rack_Slots are out of scope (requirements, "Out of scope"; decisions items 38, 40, 42, and 45). No task writes code for them.
- Task 35 measures on real hardware; its results count toward Requirement 27 only when it runs on the Reference_Hardware.
- The zone-block tasks 37 to 48 need hall-view tasks 22 to 25 first (above all 24.2 and 25.1), and those need hall-model tasks 19 and 20; task 44 also needs hall-view task 27, and task 45 hall-view tasks 25.7 and 25.8. Task 37 checks for them and is the first zone-block wave in the graph below.
- From task 38 to task 47, `npm run build` and `npm run typecheck` pass; the only tests that may fail are the assertions that task 47 restates. Task 48 is the first checkpoint after the amendment at which every test passes.
- The Block_Tint values in design choice 28 come from a scratch run on copies of the colour functions. Task 38.3 regenerates them with the real modules and reports every difference from the design's table to the user; `design.md` is not edited.
- `low-equipment-baseline.json` is recorded once, by hall-view task 28.6, after the changes of both specs. Task 47.8 only checks it, and records it only for a difference that the user confirms is explained by task 39.1; that record is then the last one. `component-labels-baseline.json` is not recorded by this amendment.
- The zone-block arbitraries go in `packages/client/test/support/arb/`: `zoned-hall.ts` (`arbZonedDataHall`), `overhead-pose.ts`, `floor-point.ts`, and `link-highlight-context.ts`, and the one-off `test/support/generate-block-tints.ts` script.
- Tasks 49 to 68 build the additions of 2026-12-03. Properties 48 to 58 and 60 to 62 are client tests in `packages/client/src` beside their modules; Property 59 is a backend test in `packages/backend/src/layout/`. Their arbitraries go in `packages/client/test/support/arb/face.ts` (`arbFaceHeight`, `arbProviderType`, `arbEntityName`, `arbDisplayedPowerState`, `arbActivityValues`), `packages/client/test/support/arb/click-target.ts` (`arbClickTarget`), and `packages/backend/test/support/arb/layout.ts` (`arbSlotCountChange`).
- The property-test and unit-test sub-tasks of tasks 49 to 68 are marked `*`, as the user asked for these additions; the tasks that update existing tests and baselines (51.2, 53.4, 57.2, 59.4, and the test updates inside 50.1, 54.1, 64.1, and 64.2), the browser read-backs (60.7, 66.3), and the Reduced_Detail test of 66.1 are not optional, because the suite does not pass without them or no property proves the same fact.
- Tasks 50, 53, 54.1, and 57 build the proposed wording of the open decisions items 87, 88, 89, and 90; task 49 checks their status first. No task edits another spec or `.kiro/steering/`, and task 67 records its benchmark results in the hall-polish folder.
- New dependency of the additions: `@fontsource/ibm-plex-mono` under `dependencies` of `@rackwalk/client` (SIL Open Font License 1.1), installed once with `npm install` so that `package-lock.json` records it (task 56.1).
- The baselines `low-equipment-baseline.json` and `component-labels-baseline.json` are recorded again by tasks 51.2, 53.4, and 57.2 only, each after inspecting the failing cases, as the paragraph "Baselines" before task 49 states.
- Tasks 69 to 71 build the default aisle width of 2.0 metres (decisions items 111 to 115). Tasks 70.2 and 70.4 build option A of the open items 112 and 113, and task 70.1 the wording of item 114; task 69 checks their status first. Only the unit tests of task 70.6 are optional; the test updates of tasks 70.3 and 70.4 and the baseline record of task 70.5 are not, because the suite does not pass without them.
- `tasks.meta.json` keys its PBT results and execution history by the exact task text; the new tasks use titles that no earlier task uses, and the completed entries stay as they are.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1", "2.3", "3.4", "4.1"] },
    { "id": 2, "tasks": ["2.2", "2.4", "3.1", "3.5"] },
    { "id": 3, "tasks": ["2.5", "2.6", "3.2", "4.2"] },
    { "id": 4, "tasks": ["3.3", "4.3", "4.4"] },
    { "id": 5, "tasks": ["4.5"] },
    { "id": 6, "tasks": ["4.6", "4.8"] },
    { "id": 7, "tasks": ["4.7"] },
    { "id": 8, "tasks": ["5"] },
    { "id": 9, "tasks": ["6.1"] },
    { "id": 10, "tasks": ["6.2", "6.5"] },
    { "id": 11, "tasks": ["6.3", "6.4"] },
    { "id": 12, "tasks": ["6.6", "6.7"] },
    { "id": 13, "tasks": ["7.1"] },
    { "id": 14, "tasks": ["7.2", "7.3", "7.4"] },
    { "id": 15, "tasks": ["7.5"] },
    { "id": 16, "tasks": ["7.6", "8.1"] },
    { "id": 17, "tasks": ["8.2"] },
    { "id": 18, "tasks": ["8.3", "8.5"] },
    { "id": 19, "tasks": ["8.4", "8.6"] },
    { "id": 20, "tasks": ["9.1", "9.3"] },
    { "id": 21, "tasks": ["9.2", "9.5", "9.8"] },
    { "id": 22, "tasks": ["9.4", "9.6", "9.7", "9.9", "9.10"] },
    { "id": 23, "tasks": ["10.1", "10.3", "10.6"] },
    { "id": 24, "tasks": ["10.2", "10.4", "10.7"] },
    { "id": 25, "tasks": ["10.5", "10.8"] },
    { "id": 26, "tasks": ["11"] },
    { "id": 27, "tasks": ["12.1"] },
    { "id": 28, "tasks": ["12.2"] },
    { "id": 29, "tasks": ["12.3", "12.4", "13.3"] },
    { "id": 30, "tasks": ["13.1"] },
    { "id": 31, "tasks": ["13.2", "14.1"] },
    { "id": 32, "tasks": ["13.4", "14.2"] },
    { "id": 33, "tasks": ["14.3"] },
    { "id": 34, "tasks": ["14.4"] },
    { "id": 35, "tasks": ["14.5", "15.1", "15.3"] },
    { "id": 36, "tasks": ["15.2", "15.4"] },
    { "id": 37, "tasks": ["15.5"] },
    { "id": 38, "tasks": ["15.6", "16.1", "16.2"] },
    { "id": 39, "tasks": ["16.3", "16.4"] },
    { "id": 40, "tasks": ["16.5", "17.1", "17.2", "17.3", "17.4"] },
    { "id": 41, "tasks": ["18"] },
    { "id": 42, "tasks": ["19.1", "19.5", "20.1", "20.4"] },
    { "id": 43, "tasks": ["19.2", "19.3", "19.6", "20.2", "20.5"] },
    { "id": 44, "tasks": ["19.4", "19.7"] },
    { "id": 45, "tasks": ["19.8", "19.9"] },
    { "id": 46, "tasks": ["19.10"] },
    { "id": 47, "tasks": ["19.11"] },
    { "id": 48, "tasks": ["19.12"] },
    { "id": 49, "tasks": ["19.13", "20.3"] },
    { "id": 50, "tasks": ["20.6"] },
    { "id": 51, "tasks": ["20.7", "21.1"] },
    { "id": 52, "tasks": ["21.2"] },
    { "id": 53, "tasks": ["21.3"] },
    { "id": 54, "tasks": ["21.4"] },
    { "id": 55, "tasks": ["21.5", "22.3"] },
    { "id": 56, "tasks": ["21.6", "22.1", "22.4"] },
    { "id": 57, "tasks": ["22.2", "22.5"] },
    { "id": 58, "tasks": ["22.6", "22.8"] },
    { "id": 59, "tasks": ["22.7", "22.9"] },
    { "id": 60, "tasks": ["22.10", "22.11"] },
    { "id": 61, "tasks": ["23"] },
    { "id": 62, "tasks": ["24.1", "25.1", "26.1", "28.1"] },
    { "id": 63, "tasks": ["24.2", "24.3", "25.2", "26.2", "27.1", "28.2"] },
    { "id": 64, "tasks": ["24.4", "25.3", "26.3", "27.2", "28.3"] },
    { "id": 65, "tasks": ["24.5", "25.4", "26.4", "27.3", "28.4"] },
    { "id": 66, "tasks": ["24.6", "25.5", "27.4", "28.5"] },
    { "id": 67, "tasks": ["27.5", "29.1"] },
    { "id": 68, "tasks": ["29.2", "29.3"] },
    { "id": 69, "tasks": ["29.4", "29.5"] },
    { "id": 70, "tasks": ["29.6", "29.8"] },
    { "id": 71, "tasks": ["29.7", "29.9", "30.1"] },
    { "id": 72, "tasks": ["30.2"] },
    { "id": 73, "tasks": ["29.10", "30.3", "30.4"] },
    { "id": 74, "tasks": ["31"] },
    { "id": 75, "tasks": ["32.1", "32.4"] },
    { "id": 76, "tasks": ["32.2", "32.3", "32.5"] },
    { "id": 77, "tasks": ["32.6", "32.7"] },
    { "id": 78, "tasks": ["32.8"] },
    { "id": 79, "tasks": ["32.9"] },
    { "id": 80, "tasks": ["33"] },
    { "id": 81, "tasks": ["34.1"] },
    { "id": 82, "tasks": ["34.2", "34.3", "34.4", "34.5"] },
    { "id": 83, "tasks": ["35"] },
    { "id": 84, "tasks": ["36"] },
    { "id": 85, "tasks": ["37"] },
    { "id": 86, "tasks": ["38.1", "38.5", "39.1", "41.1", "41.2"] },
    { "id": 87, "tasks": ["38.2", "38.3", "39.2", "39.4", "41.3"] },
    { "id": 88, "tasks": ["38.4", "38.6", "39.3", "40.1", "41.4"] },
    { "id": 89, "tasks": ["38.7", "38.8", "40.2", "40.3", "41.5", "41.6"] },
    { "id": 90, "tasks": ["41.7", "41.9", "42.1"] },
    { "id": 91, "tasks": ["41.8", "41.10", "42.2", "42.3", "42.4"] },
    { "id": 92, "tasks": ["42.5", "42.6", "42.7", "43.1"] },
    { "id": 93, "tasks": ["43.2", "44.1", "45.1"] },
    { "id": 94, "tasks": ["43.3", "43.4", "43.5", "44.2", "45.2"] },
    { "id": 95, "tasks": ["45.3", "45.4"] },
    { "id": 96, "tasks": ["45.5", "45.6", "46.1", "46.3"] },
    { "id": 97, "tasks": ["46.2", "46.4"] },
    { "id": 98, "tasks": ["47.1", "47.2", "47.3", "47.4", "47.5", "47.6", "47.7"] },
    { "id": 99, "tasks": ["47.8", "47.9"] },
    { "id": 100, "tasks": ["47.10"] },
    { "id": 101, "tasks": ["48"] },
    { "id": 102, "tasks": ["49"] },
    { "id": 103, "tasks": ["50.1", "51.1"] },
    { "id": 104, "tasks": ["50.2", "50.3", "51.2", "52.1"] },
    { "id": 105, "tasks": ["50.4", "50.5", "51.3", "52.2", "53.1"] },
    { "id": 106, "tasks": ["53.2", "53.3", "53.4"] },
    { "id": 107, "tasks": ["53.5", "53.6"] },
    { "id": 108, "tasks": ["54.1"] },
    { "id": 109, "tasks": ["54.2"] },
    { "id": 110, "tasks": ["54.3", "54.4"] },
    { "id": 111, "tasks": ["54.5"] },
    { "id": 112, "tasks": ["55"] },
    { "id": 113, "tasks": ["56.1", "56.2", "56.4", "58.1", "58.4"] },
    { "id": 114, "tasks": ["56.3", "56.5", "56.6", "57.1", "58.2", "58.3", "58.5"] },
    { "id": 115, "tasks": ["59.1", "59.2", "59.3"] },
    { "id": 116, "tasks": ["57.2", "59.4"] },
    { "id": 117, "tasks": ["57.3", "59.5", "59.6", "59.7"] },
    { "id": 118, "tasks": ["60.1", "60.4"] },
    { "id": 119, "tasks": ["60.2"] },
    { "id": 120, "tasks": ["60.3"] },
    { "id": 121, "tasks": ["60.5"] },
    { "id": 122, "tasks": ["60.6", "60.7"] },
    { "id": 123, "tasks": ["61"] },
    { "id": 124, "tasks": ["62.1", "63.1", "64.1"] },
    { "id": 125, "tasks": ["62.2", "62.3", "63.2", "64.2"] },
    { "id": 126, "tasks": ["62.4", "63.3", "64.3"] },
    { "id": 127, "tasks": ["62.5", "63.4"] },
    { "id": 128, "tasks": ["63.5", "65.1"] },
    { "id": 129, "tasks": ["65.2", "66.1"] },
    { "id": 130, "tasks": ["66.2", "66.3"] },
    { "id": 131, "tasks": ["66.4"] },
    { "id": 132, "tasks": ["67"] },
    { "id": 133, "tasks": ["68"] },
    { "id": 134, "tasks": ["69"] },
    { "id": 135, "tasks": ["70.1"] },
    { "id": 136, "tasks": ["70.2"] },
    { "id": 137, "tasks": ["70.3", "70.4"] },
    { "id": 138, "tasks": ["70.5"] },
    { "id": 139, "tasks": ["70.6"] },
    { "id": 140, "tasks": ["71"] }
  ]
}
```
