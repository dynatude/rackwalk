# Implementation Plan

Decision to confirm (label shrinking): design.md, "Decisions settled here", draws each Component label at the 9 mm em of design choice 15 when it fits its label box and shrinks it uniformly to fit when it does not, never cutting it. The user has not confirmed this yet. It is built as designed. Every task step that depends on it carries the tag **[label-shrink decision]**: task 1 (the fit assertion of Property 1), task 6.6 (the fit in `layoutText` and its tests), and task 6.10 (design choice 15 in the hall-view design). If the user decides otherwise, only those steps change.

The exploration and preservation tests reach the fixed API through two test seams in `packages/client/test/support/face-footprints.ts`: `placeWithTable` (the geometry, with or without a face furniture table) and `componentCellRect` (the face-local rectangle of a Component's grid cell). On the unfixed code they use today's API. Task 6.11 switches them to the fixed API, and that is the only change to the tests of tasks 1, 2, 4, and 5 after they are written.

- [x] 1. Write bug condition exploration test for the hidden labels
  - **Property 1: Bug Condition** - Component labels show in front of the plate
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Show that every drawn Component label stands behind the face plate (design.md, Bug Condition, `labelHidden`)
  - **Scoped PBT Approach**: The fixed examples first (a VM_Server rear face with 1 to 4 Virtual_Interfaces, a Host_Server rear face with 8 Network_Ports, a plain-marker Component), then generated halls
  - Write `packages/client/test/component-labels-and-markers.property.test.ts` with a header naming `Feature: component-labels-and-marker-overlap, Property 1: Bug Condition - Component labels show in front of the plate` and **Validates: Requirements 2.1, 2.2, 2.3**
  - Test support (design.md, Exploratory Bug Condition Checking), extending existing files where they fit:
    - `test/support/glyph-atlas.ts` (new): `fixedAtlasLayout()`, built with `assembleAtlas` from synthetic `SdfGlyph`s for `ATLAS_CHARSET`, with deterministic advances from 0.3 to 1.0 em and realistic tops and bottoms
    - `test/support/arb/glyphs.ts` (new): `arbAtlasLayout()`, with random advances and heights in the same ranges
    - `test/support/face-footprints.ts` (new): the oracle `quadFootprint(matrix)`, `textFootprint(label, atlas)` (the union of the `layoutText` quads, with the label's bounds when present), `markerFootprint(instance)`, `furnitureFootprints(eqFace, atlas)`, `offsetAlongNormal(point, face)`, and the seams `placeWithTable` and `componentCellRect`. The oracle reads only instance data, never `face-layout.ts`. It reads a label's bounds only through a helper `labelBoundsOf(label)` that returns `undefined` when the field is absent, so `npm run typecheck` passes on the unfixed code
    - `test/support/arb/declarations.ts`: add `arbClientParts(declarations)`, which registers Equipment appearances for a random subset of the declared appearance ids, with or without a face marker (1 to 4 code points) and a face label (static text of 1 to 24 code points, or a field label), and Component appearances with or without a state cue; `buildAppearanceRegistry` turns them into a registry, and kinds left out are drawn as plain units and plain markers
    - `test/support/fixed-hall.ts`: the measured cases as fixed examples: one 40-slot VM_Rack whose VM_Server holds 1 to 4 Virtual_Interfaces on the rear, one 20-slot Host_Rack whose Host_Server holds 8 Network_Ports, and a Switch_Equipment drawn as a plain unit with 3 ports; existing callers stay unchanged
  - Assertions for every drawn Component with a non-empty `componentLabelText` (design.md, Property 1): the label text equals the composed text; `PLATE_OFFSET < INDICATOR_OFFSET < TEXT_OFFSET < offsetAlongNormal(label.frame.center) ≤ COMPONENT_FACE_OFFSET`, with the offset equal to `LABEL_FACE_OFFSET`; the em height is 0.009; a plain-marker label begins with the Component_Kind's name; each field marked for display shows "Label: value" or "Label: not reported"
  - **[label-shrink decision]** The laid-out quads (`layoutText` with the label's bounds) are drawn at scale `k ≤ 1`, and `k = 1` whenever the unscaled quads fit the label box
  - The Component layer's text material has a polygon offset greater than `PLATE_POLYGON_OFFSET` and `INDICATOR_POLYGON_OFFSET` (read from a `ComponentLayer` built in Node)
  - Cases: the fixed examples; the plain-marker Component; generated halls from `arbHallState()` with `arbPublicDeclarations()`, `arbClientParts`, and `arbAtlasLayout()`, at least 100 runs
  - Run on UNFIXED code with `npm run build` then `npm run test --workspace=@rackwalk/client`
  - **EXPECTED OUTCOME**: Test FAILS (this is correct - it proves the bug exists), for example "label of `<key>` stands 0.0010 m off the face, behind the plate at 0.0015 m", and the polygon offset assertion fails because `TextQuads` has none
  - Record the failing assertions and the counterexamples under this task, and state whether they confirm root cause 1 of design.md
  - **Recorded on unfixed code:** all 9 tests fail, as expected
    - Each of the 7 fixed cases fails only on the offset: "label of `c1:vif-0`…`c1:vif-3` / `c1:port-0`…`c1:port-7` / `c1:swport-0`…`c1:swport-2` / `c1:sensor-1` stands 0.0010 m off the face, behind the plate at 0.0015 m"
    - The polygon offset test fails: the Component layer's `TextQuads` material has `polygonOffset = false`
    - Generated halls (seed 2079497308, shrunk): one Host_Server with one front Component `Comp_1_0` drawn as the plain marker, "label of `conn-1:c2` stands 0.0010 m off the face, behind the plate at 0.0015 m"
    - The label text, the plain-marker kind name, "Label: value" / "Label: not reported", the 9 mm em, and the fit (k = 1) assertions pass
    - These results confirm root cause 1: the label stands at `LABEL_FACE_OFFSET` = 1 mm, behind the plate at 1.5 mm, and its material has no polygon offset
  - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3_

- [x] 2. Write bug condition exploration test for markers over the face furniture
  - **Property 2: Bug Condition** - Component markers and labels stay clear of the face furniture
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Show that the Component grid ignores the Status_LED, the icon, the face marker, the Power_Indicator, and the face label (design.md, Bug Condition, `overlapsFurniture`)
  - **Scoped PBT Approach**: The measured cases first (2, 3, and 4 Virtual_Interfaces on a VM_Server rear face), then a VM_Server front with many Components, a plain unit with a face label, and generated halls
  - Add the Property 2 cases to `packages/client/test/component-labels-and-markers.property.test.ts`, and add `Property 2: Bug Condition - Component markers and labels stay clear of the face furniture` and **Validates: Requirements 2.4, 2.5** to its header
  - Place the geometry through `placeWithTable` (on the fixed code: `faceFurnitureTable(declarations, registry, atlasTextMeasure(atlas))`, built from the same declarations, registry, and atlas that the oracle uses)
  - Assertions for every face of every Equipment item of every Equipment_Kind and height (design.md, Property 2): every marker footprint and every label footprint lies inside the face rectangle and at least `COMPONENT_CLEARANCE − 1e-9` m from every footprint of `furnitureFootprints(eqFace, atlas)`, the VM_Marker's hatch band and the letters "VM" included; the marker and label of each Component lie inside `componentCellRect` of that Component, so the footprints of different Components do not overlap
  - Cases: 2 to 4 Virtual_Interfaces on the VM_Server rear (the "VM" text and the band); a VM_Server front with enough Components to reach the Power_Indicator; the plain Switch_Equipment with its face label and 3 ports; the Host_Server with 8 Network_Ports; generated halls with `arbClientParts` and `arbAtlasLayout()`, 0 to 12 Components per face, the generators kept within the face-label bound of design.md, Fix Implementation, Part 1, item 6, at least 100 runs
  - Run on UNFIXED code with `npm run build` then `npm run test --workspace=@rackwalk/client`
  - **EXPECTED OUTCOME**: Test FAILS (this is correct - it proves the bug exists), for example "marker of `<key>` (−0.143 to −0.127) overlaps the marker text of `<entity>` (−0.150 to −0.11x)" with two Components, and "… overlaps the marker band (−0.236 to −0.156)" with three or four
  - Record the failing assertions and the counterexamples under this task. If a case fails for another reason, such as a furniture position the oracle computes differently from `faceInstances`, record it and stop
  - **Recorded on unfixed code:** 7 of the 8 Property 2 tests fail, as expected; every failure is a Component footprint over the furniture, outside the face, or outside its cell
    - VM_Server rear with 2 Virtual_Interfaces: "marker of `c1:vif-0` (u −0.1430 to −0.1270) overlaps the marker text of `c1:vm-1` (u −0.1519 to −0.1172)"; its label (u −0.2880 to 0.0180) overlaps the Status_LED, the icon, the band, and the text and leaves its cell (u −0.27 to 0)
    - VM_Server rear with 3 and 4 Virtual_Interfaces: "marker of `c1:vif-0` (u −0.1880 to −0.1720 / −0.2105 to −0.1945) overlaps the marker band of `c1:vm-1` (u −0.2360 to −0.1560)"; the outer labels leave the face (u to ±0.333 / ±0.357 on a ±0.300 face)
    - Host_Server rear with 8 Network_Ports: markers of `c1:port-0` and `c1:port-7` are 0.0026 m from the health icon; labels leave the face (u −0.3400) and their cells and overlap the Status_LED and the icon
    - Plain Switch_Equipment with 3 ports: every marker and label overlaps the face label "Switch_Equipment" (u −0.0716 to 0.1916)
    - VM_Server front with 12 Sensors: markers of `c1:vmsensor-01`…`03` overlap the band and the "VM" text; labels of `c1:vmsensor-10` and `11` overlap the Power_Indicator (u 0.2680 to 0.2880)
    - Generated halls (seed −1188517874, shrunk): a plain VM_Server front with 3 plain-marker Components of `Comp_1_0`, "label of `conn-1:c6` (u −0.0118 to 0.0118) is 0.0060 m from the face label of `conn-1:e4` (u 0.0178 to 0.1022)", below the clearance
    - The Host_Server front with one plain-marker Sensor passes (one centred Component clears the furniture)
    - No case failed for another reason: the furniture footprints match `faceInstances` (Status_LED at u −0.288 to −0.268, icon −0.262 to −0.242, band −0.236 to −0.156). These results confirm root cause 2: the Component grid takes 0.9 of the face width and ignores the furniture
  - _Requirements: 1.4, 1.5, 2.4, 2.5_

- [x] 3. Split the Component-dependent digests out of the low-equipment preservation baseline (BEFORE implementing fix)
  - The fix moves Component positions on purpose, and `visibleComponents` and `visibleLinks` are digested inside the level-camera cases of `packages/client/test/low-equipment-visible.preservation.property.test.ts` (design.md, Risks and known limits)
  - Move `canonical` and `digestOf` from that test to `packages/client/test/support/digest.ts`, unchanged, and import them from there
  - Split each level-camera case into two digests: `level-camera` (every output except `visibleComponents` and `visibleLinks`) and `level-camera-components` (`visibleComponents` and `visibleLinks` only); keep the cases, seeds, and arbitraries as they are
  - Add a selective recording mode: `RACKWALK_RECORD_BASELINE=components` rewrites only the `level-camera-components` entries and keeps every other entry of the file; `RACKWALK_RECORD_BASELINE=1` keeps its meaning
  - Update the baseline's description text: the split was recorded before bugfix `component-labels-and-marker-overlap`, and only the `level-camera-components` entries are recorded again, once, after that fix
  - Run once with `RACKWALK_RECORD_BASELINE=1` on UNFIXED code, then normally; confirm with `git diff` on `packages/client/test/support/low-equipment-baseline.json` that only the level-camera entries changed
  - **EXPECTED OUTCOME**: The low-equipment preservation test PASSES on unfixed code with the split baseline
  - _Requirements: 3.1, 3.2, 3.7_

- [x] 4. Write preservation property tests for the Equipment drawing and the Component looks (BEFORE implementing fix)
  - **Property 3: Preservation** - Equipment drawing, label text, and Component looks are unchanged
  - **IMPORTANT**: Follow observation-first methodology
  - Write `packages/client/test/component-labels-and-markers.preservation.property.test.ts` with fast-check, at least 100 runs per property, with a header naming `Feature: component-labels-and-marker-overlap, Property 3: Preservation - Equipment drawing, label text, and Component looks are unchanged` and **Validates: Requirements 3.4, 3.6, 3.8, 3.9, 3.10, 3.11**
  - Observe on UNFIXED code, for cases from a fixed seed over `arbHallState()`, `arbPublicDeclarations()`, and `arbClientParts`: the `buildEquipmentInstances` output (plates, Status_LEDs and their blinking, icons, VM_Marker bands and text, Power_Indicators, face labels), and per resolved Component the looks of `componentInstance`: `key`, `entityKey`, `kind`, `panelFace`, `right`, `up`, `normal`, `health`, `colour`, `icon`, `cue`, `appearance`, `shapeKey`, label text, and label colour; leave out `center`, `size`, `label.frame`, the label bounds, and `label.height`, which the fix changes on purpose
  - Recorded baseline: `RACKWALK_RECORD_BASELINE=1` writes one SHA-256 digest per case (`digestOf` from `test/support/digest.ts`) to `packages/client/test/support/component-labels-baseline.json`; other runs compare, and a missing file fails
  - Cases (design.md, Preservation Checking, test cases 1, 2, 3, 8): Equipment instance digests; Component looks and label text digests; faces with no Components or with their View_Layer off have no marker and no label instance, and their Equipment instance equals the recorded one; the Status_LED Health_State equals the recorded one, including counted Components whether or not they are drawn
  - Run once with `RACKWALK_RECORD_BASELINE=1` on UNFIXED code to write the baseline, then run normally on UNFIXED code
  - **EXPECTED OUTCOME**: Tests PASS (this confirms baseline behavior to preserve)
  - _Requirements: 3.4, 3.6, 3.8, 3.9, 3.10, 3.11_

- [x] 5. Write preservation property tests for the position readers (BEFORE implementing fix)
  - **Property 4: Preservation** - Every position reader agrees with the drawn marker
  - **IMPORTANT**: Follow observation-first methodology
  - Add the Property 4 cases to `packages/client/test/component-labels-and-markers.preservation.property.test.ts`, at least 100 runs per property, and add `Property 4: Preservation - Every position reader agrees with the drawn marker` and **Validates: Requirements 3.1, 3.2, 3.3, 3.5, 3.7** to its header
  - These properties compare readers with each other and need no baseline. Each runs on the geometry without a table and on `placeWithTable` (the same geometry on unfixed code)
  - Cases (design.md, Preservation Checking, test cases 4 to 7):
    - Reader agreement: `componentPosition`, the marker centre of `componentInstance`, the position that `visibleComponents` tests against the draw distance, the first or last point of each `routeLink` route ending at the Component, the Component outline centre of `highlight-instances.ts` less `MARKER_DEPTH / 2 + COMPONENT_OUTLINE_STANDOFF` along the normal, and the tooltip anchor are one point
    - Picking: a ray aimed at a point drawn uniformly inside `componentCellRect` of a drawn Component, at least 1e-6 m from its edges, on the plane `COMPONENT_FACE_OFFSET` off the face, picks that Component; a ray at a point on the face outside every cell picks no Component and falls through to the Equipment pick
    - Order and fit: shuffled arrival orders give the same cells in code-unit key order, in reading order; each marker fits its cell with edge ≤ `MAX_MARKER_SIZE`; no two markers of a face overlap
    - Draw distance and single Component: `visibleComponents` equals the reference model of `test/support/arb/geometry.ts`; a face with one Component draws its marker wherever `faceShown` holds within the effective Component_Draw_Distance; Components beyond it have no marker and no label, also under the Reduced_Detail_Mode
  - Run on UNFIXED code with `npm run test --workspace=@rackwalk/client`
  - **EXPECTED OUTCOME**: Tests PASS (this confirms baseline behavior to preserve)
  - _Requirements: 3.1, 3.2, 3.3, 3.5, 3.7_

- [x] 6. Fix: one face layout for Components and furniture, and labels in front of the plate

  - [x] 6.1 Add the shared face layout `src/geometry/face-layout.ts`
    - New pure module in `packages/client/src/geometry/`, importing only `./vec.js` and contract types (design.md, Fix Implementation, Part 1)
    - Move the face constants from `render-model/equipment-instances.ts`, unchanged in value, and `faceLabelHeight`; export `EDGE_MARGIN` and `INDICATOR_GAP`; re-export from `equipment-instances.ts` everything it exports today, so no other import changes
    - Add `COMPONENT_CLEARANCE = INDICATOR_GAP`, `TEXT_ADVANCE_BOUND_EM = 1.0`, `TEXT_INK_OVERHANG_EM = 0.1`; move `COMPONENT_GRID_HEIGHT_SHARE` here and re-export it from `component-position.ts`
    - Add the types `FaceFurniture`, `FaceFurnitureTable`, `TextMeasure`, `FaceLayout`, and `ComponentArea`, and `BOUND_TEXT_MEASURE`
    - `furniturePositions(width, height)` with exactly the expressions and operation order of `faceInstances`; `faceInstances` calls it in place of its local expressions, so the floats stay bit-identical
    - `faceLayout(size, furniture, measure)`: the reserved intervals widened by `COMPONENT_CLEARANCE`, the widest free interval inside the edge margins (ties to the leftmost) as the area's u-range, v = ±`COMPONENT_GRID_HEIGHT_SHARE × h / 2`, and the fallback with `labelOverlap: true` when no free interval remains
    - `DEFAULT_FACE_FURNITURE` for callers without a table (unit tests, `bench/`, `packages/backend/bench/`)
    - Write `src/geometry/face-layout.test.ts` with the measured values of design.md, Unit Tests, and `src/geometry/face-layout.area.property.test.ts` (area inside the margins, clearance from every reserved interval, positive width; at least 100 runs, tagged with Property 2)
    - Confirm that no `geometry/` file imports from `render-model/`, `renderer/`, `extensions/`, `overlays/`, or `panels/`
    - _Bug_Condition: isBugCondition(X) from design, part overlapsFurniture(inst, eqFace)_
    - _Expected_Behavior: Property 2 from design_
    - _Preservation: Property 3 from design (Equipment instance data unchanged)_
    - _Requirements: 2.4, 2.5, 3.4_

  - [x] 6.2 Build the face furniture table in `src/render-model/face-furniture.ts`
    - Move `faceContentOf(kindName, declarations, registry)` out of `equipmentInstance` with no change in behaviour, and call it from `equipmentInstance` (design.md, Fix Implementation, Part 2)
    - `faceFurnitureTable(declarations, registry, measure)`: `{ front, rear }` per declared Equipment_Kind, lazily for undeclared kinds drawn as the plain unit, memoized per (declarations, registry, measure) identity in a `WeakMap`
    - Write `src/render-model/face-furniture.test.ts` with the cases of design.md, Unit Tests
    - _Bug_Condition: isBugCondition(X) from design, part overlapsFurniture(inst, eqFace)_
    - _Expected_Behavior: Property 2 from design_
    - _Preservation: Property 3 from design_
    - _Requirements: 2.4, 2.5, 3.4_

  - [x] 6.3 Carry the table in the geometry options
    - `geometry/place-hall.ts`: optional `GeometryOptions.faceFurniture`, copied by `resolveOptions` only when given; `EquipmentGeometry` gets no new field
    - `geometry/re-place-hall.ts`: compare `options.faceFurniture` by identity, and set `frameMoved` when it differs
    - _Expected_Behavior: Property 2 from design_
    - _Preservation: geometry of callers without a table unchanged, including the explicit-width digests of `low-equipment-baseline.json`_
    - _Requirements: 2.5, 3.1_

  - [x] 6.4 Read the Component grid from the Component area in `src/geometry/component-position.ts`
    - `componentArea(geometry, equipment, face)`, memoized per table, kind, face, width, and height
    - `cellPoint(area, cell, offset)`, `cellRect(area, cell)`, and `cellAt(area, columns, rows, u, v)` with today's edge rule; `cellOnFace` and `componentPosition` use `componentGrid(count, u1 − u0, v1 − v0)`
    - Remove `COMPONENT_GRID_WIDTH_SHARE`; update the header comment
    - Extend `src/geometry/component-position.test.ts`: `cellPoint` and `cellAt` invert each other, including the edge rule, and `componentGrid` uses the area's aspect
    - _Bug_Condition: isBugCondition(X) from design, part overlapsFurniture(inst, eqFace)_
    - _Expected_Behavior: Property 2 from design_
    - _Preservation: Property 4 from design (one source for every position reader)_
    - _Requirements: 2.4, 2.5, 3.1, 3.2, 3.3_

  - [x] 6.5 Move every position reader to the Component area
    - `render-model/component-instances.ts`: `markerSize(area, cell)` with the same shares and maximum; `componentInstance` reads `componentArea` once
    - `render-model/draw-set.ts`, `visibleComponents`: `componentArea` per face and `cellPoint(area, …)`; `faceShown` unchanged
    - `navigation/pick.ts`, `pickComponent`: the hit on the plane at `COMPONENT_FACE_OFFSET` to face-local (u, v), then `cellAt(componentArea(...), …)`; update the doc comment and drop the `COMPONENT_GRID_*` imports
    - `render-model/highlight-instances.ts`: `cellPoint(area, cell)` and `markerSize(area, cell)`; `componentScale` unchanged
    - Confirm that `geometry/link-route.ts`, `input/input-controller.ts` (tooltip anchor), and the Go_To and focus paths read `componentPosition` and need no change
    - _Bug_Condition: isBugCondition(X) from design, part overlapsFurniture(inst, eqFace)_
    - _Expected_Behavior: Property 2 from design_
    - _Preservation: Property 4 from design_
    - _Requirements: 2.4, 2.5, 3.2, 3.3, 3.5, 3.7_

  - [x] 6.6 Put the labels in front of the plate and fit them to their cell
    - `render-model/component-instances.ts`: `LABEL_FACE_OFFSET = 0.004`; the frame centre is `cellPoint(area, cell, LABEL_FACE_OFFSET) − up × labelDrop`; the doc comment states `PLATE_OFFSET < INDICATOR_OFFSET < TEXT_OFFSET < LABEL_FACE_OFFSET ≤ COMPONENT_FACE_OFFSET`
    - The label box: from the marker's bottom edge to the cell's bottom, inset by `LABEL_SIDE_GAP = 0.001` on the left and right; the anchor stays at `vc − (size/2 + LABEL_GAP + COMPONENT_LABEL_HEIGHT/2)` when the box is tall enough, and otherwise moves to the box's vertical centre; `label.bounds` holds the box relative to the anchor
    - **[label-shrink decision]** `renderer/glyph-layout.ts`: `TextLabel.bounds?` and `layoutText(atlas, text, height, align, bounds?)`, which scales the quads about the label origin by `k = min(1, …)` so that they lie inside the bounds; `labelInstances` passes `label.bounds`; face texts carry no bounds
    - `renderer/glyph-atlas.ts`: optional `polygonOffset` option of `TextQuads`, applied as the plate's is; without it the material is unchanged
    - `renderer/component-layer.ts`: `COMPONENT_LABEL_POLYGON_OFFSET = 3` for its `TextQuads`
    - `componentLabelText` and the label colour stay unchanged
    - Tests: `src/render-model/component-instances.test.ts` (the offset order, the 1U anchor at −13.5 mm and box −8 to −20 mm, the anchor moved in short cells); **[label-shrink decision]** `src/renderer/glyph-layout.test.ts` (bit-identical quads without bounds, unscaled when the text fits, scaled to touch the tightest side when it does not) and `src/renderer/glyph-layout.fit.property.test.ts` (quads inside the bounds, `k ≤ 1`, `k = 1` when they fit; at least 100 runs, tagged with Property 1)
    - _Bug_Condition: isBugCondition(X) from design, part labelHidden(inst, eqFace), and overlapsFurniture for labels_
    - _Expected_Behavior: Property 1 and Property 2 from design_
    - _Preservation: Property 3 from design (label text and colour, face text materials unchanged)_
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 3.10_

  - [x] 6.7 Have the Hall_Renderer pass the real table
    - `renderer/glyph-layout.ts`: `atlasTextMeasure(layout)`, memoized per layout, with `extent` from the `layoutText` quads and `boundWidth` from the atlas's largest advance and overhang
    - `renderer/hall-renderer.ts`: `HallSyncOptions.faceFurniture?(declarations)`; `#load` and `#change` place the hall with the table; a change of the declarations signal while a Data_Hall is open reloads that hall's geometry
    - `app/bootstrap-three.ts`: `textMeasure` on the `HallRendererHandle`; `app/bootstrap.ts`: `faceFurniture: (d) => faceFurnitureTable(d, registry, handle.textMeasure)` to `HallSync`
    - _Expected_Behavior: Property 2 from design (positions placed with the same table the Component layer draws with)_
    - _Preservation: Property 4 from design_
    - _Requirements: 2.4, 2.5, 3.2_

  - [x] 6.8 Update existing tests that assert concrete Component coordinates or grid shares
    - For example `component-instances.test.ts`, `link-route.test.ts`, `pick.test.ts`, and `draw-set.test.ts`: change expected coordinates to the Component area; keep every test that compares a reader with `componentPosition` as it is
    - `pick.test.ts`: add the case that aims at the old grid position over the "VM" text and now picks the VM_Server, not a Component
    - Do not change hall-view Properties 18 and 19 (`draw-set.components.property.test.ts`, `draw-set.links.property.test.ts`); they run unchanged on the new positions
    - Do not weaken an assertion to make it pass; if a test fails for a reason other than the moved Component positions, stop and report it
    - _Preservation: Property 4 from design_
    - _Requirements: 3.1, 3.2, 3.3_

  - [x] 6.9 Add the integration tests
    - `HallSync` with the real `EquipmentLayer` and `ComponentLayer` on a three.js `Scene` in Node, for the fixed VM_Server and Host_Server examples: the Component layer's text `InstancedMesh` holds the glyphs of every label, its material has polygon offset 3, the face text material has none, and reloading the declarations re-places the geometry with the new table
    - Confirm that `test/hall-tooltip.integration.test.ts` and the pick integration cases still point at a Component's position and get that Component
    - _Requirements: 2.1, 3.2_

  - [x] 6.10 Update the hall-view design text
    - In `.kiro/specs/hall-view/design.md`, each change marked "(bugfix `component-labels-and-marker-overlap`)": design choice 15 (**[label-shrink decision]** labels at 4 mm in front of the plate, inside the label box, at 9 mm em when they fit and shrunk uniformly otherwise), design choices 4 and 5 (Components fill the Component area of `face-layout.ts`), and design choice 14 (the VM_Marker and the other face furniture are reserved from the Component area)
    - Do not change `bugfix.md` or `design.md` of this spec
    - _Requirements: 2.1, 2.4, 2.5_

  - [x] 6.11 Switch the test seams and re-record the Component-dependent low-equipment digests
    - In `test/support/face-footprints.ts`, switch `placeWithTable` to `placeHall(layout, { faceFurniture: faceFurnitureTable(declarations, registry, atlasTextMeasure(atlas)) })` and `componentCellRect` to `cellRect(componentArea(...), cell)`; change nothing else in the tests of tasks 1, 2, 4, and 5
    - Run the low-equipment preservation test once with `RACKWALK_RECORD_BASELINE=components`, then normally; confirm with `git diff` that only the `level-camera-components` entries of `low-equipment-baseline.json` changed
    - Do not re-record `component-labels-baseline.json`
    - _Preservation: Preservation Requirements from design, Risks and known limits (the low-equipment baseline)_
    - _Requirements: 3.1, 3.2, 3.7_

  - [x] 6.12 Verify the label exploration test now passes
    - **Property 1: Expected Behavior** - Component labels show in front of the plate
    - **IMPORTANT**: Re-run the SAME test from task 1 - do NOT write a new test
    - **EXPECTED OUTCOME**: Test PASSES (confirms Bug 1 is fixed)
    - _Requirements: 2.1, 2.2, 2.3_

  - [x] 6.13 Verify the furniture exploration test now passes
    - **Property 2: Expected Behavior** - Component markers and labels stay clear of the face furniture
    - **IMPORTANT**: Re-run the SAME test from task 2 - do NOT write a new test
    - **EXPECTED OUTCOME**: Test PASSES (confirms Bug 2 is fixed)
    - _Requirements: 2.4, 2.5_

  - [x] 6.14 Verify the Equipment and Component looks preservation tests still pass
    - **Property 3: Preservation** - Equipment drawing, label text, and Component looks are unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 4 - do NOT write new tests, and do not re-record the baseline
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - _Requirements: 3.4, 3.6, 3.8, 3.9, 3.10, 3.11_

  - [x] 6.15 Verify the position reader preservation tests still pass
    - **Property 4: Preservation** - Every position reader agrees with the drawn marker
    - **IMPORTANT**: Re-run the SAME tests from task 5 - do NOT write new tests
    - Also re-run the low-equipment preservation test; every entry except `level-camera-components` must match the baseline of task 3
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - _Requirements: 3.1, 3.2, 3.3, 3.5, 3.7_

- [x] 7. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint`, each once and never in watch mode
  - Confirm that no file under `packages/backend/` changed (Requirement 3.11) and that the backend tests pass unchanged
  - Report any failure that this fix did not cause, with its file, instead of changing unrelated code
  - The manual visual check of design.md, Integration Tests, is optional and not part of this checkpoint: the user runs `npm run dev --workspace=@rackwalk/client` in their own terminal against `packages/backend/config/example.simulated.json`
  - Remind the user that the label-shrink decision (tasks tagged **[label-shrink decision]**) is still to confirm; ask the user if questions arise
  - _Requirements: 3.11_
