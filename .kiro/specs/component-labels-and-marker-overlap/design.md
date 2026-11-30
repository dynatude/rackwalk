# Component Labels and Marker Overlap Bugfix Design

## Overview

Two provider-neutral defects in how the Hall_Renderer draws Components on Equipment faces, found by computing positions from the code of `packages/client`:

- **Bug 1, labels never show.** `componentInstance` (`src/render-model/component-instances.ts`) places each Component label 1 mm off the Equipment face (`LABEL_FACE_OFFSET = 0.001`). The face plate stands 1.5 mm off the face (`PLATE_OFFSET`, `src/render-model/equipment-instances.ts`) with a polygon offset toward the camera (`PLATE_POLYGON_OFFSET = 1`, `src/renderer/equipment-layer.ts`), and the label text material (`TextQuads`, `src/renderer/glyph-atlas.ts`) depth-tests against it. The opaque plate therefore hides every label.
- **Bug 2, markers overlap the face furniture.** The Component grid spans 90% of the face width centred on the face (`COMPONENT_GRID_WIDTH_SHARE = 0.9`, `src/geometry/component-position.ts`). It ignores the Status_LED, the Health_State icon, the face marker (the VM_Marker's hatch band and "VM" letters, or another appearance's marker), the Power_Indicator, and the face label that `faceInstances` lays out on the same face.

The fix has three parts:

1. **One face layout for both layers.** A new pure module, `src/geometry/face-layout.ts`, holds the face layout constants and computes where `faceInstances` puts each piece of face furniture and, from that, the **Component area**: the widest part of the face that no furniture uses. `faceInstances` takes its positions from this module, with the same expressions, so the Equipment drawing does not change. Every reader of Component positions (`componentPosition`, `cellPoint`, `componentGrid`, `markerSize`, the draw set, picking, highlights, Link routes, tooltips) reads the Component grid from the Component area, through one function.
2. **Labels that fit their cell.** Each label gets a box: the part of its grid cell below its marker. The text layout (`layoutText`, `src/renderer/glyph-layout.ts`) draws the label at the 9 mm em of design choice 15 when it fits the box and shrinks it uniformly to fit when it does not, using the atlas's real glyph metrics. Labels are never cut and never leave their cell.
3. **Labels in front of the plate.** The label stands 4 mm off the face, in front of the plate (1.5 mm), the indicators (3 mm), and the face text (3.5 mm), and behind the Component position (5 mm). The Component layer's text material gets a polygon offset of 3, above the plate's 1 and the indicators' 2.

The Rackwalk_Backend, the Layout, the Equipment instance data, and the label texts are unchanged. Verification is by computed geometry in Vitest and fast-check. A manual visual check in a browser is optional.

## Glossary

- **Bug_Condition (C)**: A drawn Component whose label lies behind the face plate (C₁), or whose marker or label overlaps a piece of face furniture or leaves the face (C₂). Defined below.
- **Property (P)**: The label of every drawn Component stands in front of the plate and shows the composed label text, and the marker and label of every drawn Component lie inside the face and clear of all face furniture.
- **Preservation**: The Equipment instance data, the label text, the Component order, appearance, colour, icon, and cue, the agreement of every position reader with the drawn marker, the Component_Draw_Distance, and the backend response stay as they are.
- **Face furniture**: What `faceInstances` (`src/render-model/equipment-instances.ts`) draws on one face of an Equipment item, apart from the plate: the Status_LED, the Health_State icon, the face marker band and its text, the Power_Indicator (a symbol, or "?" for Unknown) on the front of a VM_Server, and the face label of a plain unit or of an appearance.
- **Face-local coordinates**: (u, v) in metres in the face's `PlaneRect` frame, from the face centre: u along `right`, v along `up`, as a viewer in front of the face sees it.
- **Footprint**: The rectangle, in face-local coordinates, that a drawn shape covers when projected onto the face plane along its normal. Two footprints overlap when their interiors intersect.
- **`FaceFurniture`**: New type in `src/geometry/face-layout.ts`. What one face of an Equipment_Kind shows: the face marker text (or none), whether the Power_Indicator is there, and the face label (static text, a field label bounded by its longest drawn value, or none).
- **`FaceFurnitureTable`**: New type. The `FaceFurniture` of each face of each Equipment_Kind, together with the `TextMeasure` used to size the texts. `faceFurnitureTable(declarations, registry, measure)` in the new `src/render-model/face-furniture.ts` builds it.
- **`TextMeasure`**: New type in `face-layout.ts`. Gives the horizontal extent of the glyph quads of a text at an em height, and an upper bound for any text of n code points. `atlasTextMeasure(layout)` (`glyph-layout.ts`) measures with the real atlas. `BOUND_TEXT_MEASURE` uses `TEXT_ADVANCE_BOUND_EM` (1.0 em per code point) plus `TEXT_INK_OVERHANG_EM` (0.1 em on each side), and is used only where no table is given.
- **`FaceLayout`**: New type, the result of `faceLayout(size, furniture, measure)`. It holds the furniture positions that `faceInstances` draws, the reserved u-intervals, and the Component area.
- **Component area**: The `ComponentArea` (`{ face, u0, u1, v0, v1 }`, face-local) of one face of one Equipment item. Its u-range is the widest free interval between reserved intervals, inside `±(w/2 − EDGE_MARGIN)`. Its v-range is `±COMPONENT_GRID_HEIGHT_SHARE × h / 2`, which keeps today's 0.8 share.
- **Reserved interval**: The u-extent of one piece of face furniture, widened by `COMPONENT_CLEARANCE` (6 mm, equal to `INDICATOR_GAP`) on each side.
- **Label box**: The part of a Component's grid cell below its marker, inset by `LABEL_SIDE_GAP` (1 mm) on the left and right. Its label must stay inside it.
- **Label fit**: The new optional `TextLabel.bounds` (label-local metres from the label origin). With it, `layoutText` scales the text by `k = min(1, …)` so that every glyph quad lies inside the bounds.

## Bug Details

### Bug Condition

Bug 1 affects every drawn Component with a non-empty label. Bug 2 affects every drawn Component whose cell, at 90% of the face width centred on the face, lands on the left furniture, the Power_Indicator, or a face label.

**Formal Specification:**
```
// X = (state, geometry, context, atlas, key): a displayed state, its geometry, the Component
// instance context (declarations, registry), a glyph atlas layout, and a Component key that
// visibleComponents draws for some camera.

FUNCTION offsetAlongNormal(point, face)
  RETURN dot(point − face.center, face.normal)
END FUNCTION

FUNCTION labelHidden(inst, eqFace)
  IF inst.label = undefined THEN RETURN false
  RETURN offsetAlongNormal(inst.label.frame.center, face(inst)) ≤ PLATE_OFFSET
         AND overlaps(labelFootprint(inst.label, atlas), plateFootprint(eqFace.plate))
END FUNCTION

FUNCTION furnitureFootprints(eqFace, atlas)
  // From the Equipment instance data, not from the new face layout, so the oracle is
  // independent of the fix.
  RETURN { quadFootprint(eqFace.led.matrix), quadFootprint(eqFace.icon.matrix) }
       ∪ (eqFace.marker ≠ undefined ? { quadFootprint(eqFace.marker.band.matrix),
                                        textFootprint(eqFace.marker.text, atlas) } : ∅)
       ∪ (eqFace.power ≠ undefined ? { quadFootprint(eqFace.power.quad.matrix) }
                                     ∪ { textFootprint(eqFace.power.label, atlas) if defined } : ∅)
       ∪ { textFootprint(l, atlas) : l ∈ eqFace.labels }
END FUNCTION

FUNCTION overlapsFurniture(inst, eqFace)
  M ← markerFootprint(inst)                       // centre ± size/2 along right and up
  L ← inst.label = undefined ? ∅ : labelFootprint(inst.label, atlas)
  F ← furnitureFootprints(eqFace, atlas)
  RETURN (∃ f ∈ F : overlaps(M, f) OR overlaps(L, f))
         OR NOT (M ⊆ faceRect(inst) AND L ⊆ faceRect(inst))
END FUNCTION

FUNCTION isBugCondition(X)
  INPUT: X as above
  OUTPUT: boolean
  inst   ← componentInstance(state, geometry, key, context)
  eqFace ← face of equipmentInstance({state, geometry, registry, declarations}, inst.entityKey)
           named by inst.panelFace
  IF inst = undefined OR eqFace = undefined THEN RETURN false
  RETURN labelHidden(inst, eqFace) OR overlapsFurniture(inst, eqFace)
END FUNCTION
```

`textFootprint` and `labelFootprint` lay the text out with `layoutText` on the given atlas, applying `bounds` where the label has them, and take the union of its glyph quads. The plate is opaque and the label quads lie inside the plate's footprint, so on the unfixed code `labelHidden` is true for every Component with a label: the label stands 1 mm off the face, below the plate at 1.5 mm.

### Examples

All figures are face-local, in metres, on a 0.6 m wide face.

- **Bug 1, any face.** One Virtual_Interface on a VM_Server rear face (0.6 × 0.05 m) is centred at v = 0 with a 16 mm marker. Its label is centred at v = −0.0135 (`size / 2 + LABEL_GAP + 0.009 / 2`), with its em box from −0.018 to −0.009, and stands 1 mm off the face. The plate covers v = ±0.024 at 1.5 mm, so it covers the whole label. Expected: the label stands 4 mm off the face, in front of the plate, and shows "IP addresses: … · Connection state: …".
- **Bug 1, plain marker.** A Component_Kind whose appearance the client lacks is drawn as the plain marker with the label "<Kind name> · …". That label is hidden the same way (1.2). Expected: the kind name shows (2.2).
- **Bug 2, two Components on a VM_Server face.** Cell centres are at `((i + 0.5) / 2 − 0.5) × 0.54`, so −0.135 and +0.135. The left marker spans −0.143 to −0.127. The "VM" text starts at −0.150 at a 30 mm em and stands 3.5 mm off the face, so the marker, 2 to 8 mm off the face, covers the letters. Expected after the fix: the Component area runs from −0.081 to 0.288 on the rear (see the area examples below), the cell centres are 0.01125 and 0.19575, and the left marker spans 0.00325 to 0.01925, 84 mm clear of the "VM" text bound.
- **Bug 2, three or four Components.** The leftmost centre is −0.18 or −0.2025, on the hatch band (−0.236 to −0.156). Expected after the fix with four: centres −0.034875, 0.057375, 0.149625, and 0.241875 on the rear, all right of −0.081.
- **Host_Server rear, 8 Network_Ports (0.6 × 0.1 m).** Before the fix, the leftmost marker edge is −0.239, 3 mm clear of the icon edge (−0.242), by chance. Expected: the area runs from −0.236 to 0.288 (no marker, no label, no Power_Indicator), and 8 cells of 0.0655 m with centres from −0.20325 to 0.25525 keep at least 6 mm from the icon by construction.
- **Edge, plain unit with Components.** A Switch_Equipment drawn as the plain unit, because its appearance is missing, shows the label "Switch_Equipment" centred at u = 0.06 at a 25 mm em. Before the fix, the cells run over it. Expected: the label's measured extent is reserved, and the Components take the widest free interval, here the one right of the label.
- **Edge, long label.** A Network_Port label "Speed (Mbit/s): 25000 · Link state: Up" (38 code points) is about 0.19 m wide at 9 mm with an average advance of 0.55 em. In a 0.0655 m cell, the label box is 0.0635 m wide, so the label is drawn at about 3 mm em (k ≈ 0.34). With 2 ports on the face it is drawn at the full 9 mm.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- Each Component's position still depends only on the Layout and on which Components its Equipment item holds on that face, for a fixed face furniture table. The Components are still spread in code-unit order of their keys, in reading order (3.1).
- Link routes, the draw set and its Component_Draw_Distance test, the pointer ray and picking, the Association_Highlight and focus outlines, the Go_To_Control, and the tooltip still read the position from the same source as the drawn marker (`componentPosition` / `componentArea`), and the pointer ray picks the Component whose marker it hits (3.2).
- Each marker still fits its cell (`markerSize`: `MAX_MARKER_SIZE`, `MARKER_CELL_WIDTH_SHARE`, `MARKER_CELL_HEIGHT_SHARE`), and the markers of a face do not overlap (3.3).
- The plate, Status_LED, icon, VM_Marker, Power_Indicator, and face label instance data of every Equipment item are the same as before: positions, sizes, offsets, colours, and the blinking of a Critical Status_LED (3.4). The face text materials do not change.
- A face with exactly one Component still draws that marker on the face, wherever `faceShown` shows the face and the Component lies within the draw distance (3.5).
- Faces without Components, and faces whose Components' View_Layer is off, draw as before (3.6).
- Components beyond the effective Component_Draw_Distance still draw no marker and no label (3.7).
- The Panel_Face, the appearance or plain marker, the Health_State colour and icon, and the state cue are unchanged (3.8).
- The Status_LED still shows the Health_State including counted Components (3.9).
- The label text is still composed by `componentLabelText`: the kind name for a plain marker, "Label: value" for each field marked for display, the separator " · ", and "not reported" (3.10).
- No file under `packages/backend/` changes (3.11).

**Scope:** Every input outside the bug condition keeps its behaviour. These are the Equipment instances of every Equipment_Kind, the faces without drawn Components, Components without a label that are already clear of the furniture, every face text, the Rack and hall drawing, the Links' Link_Kinds and appearances, and all backend behaviour. Only the Component positions, the marker sizes that follow from the new cells, the label placement, offset, and fit, and the Component label material change.

## Hypothesized Root Cause

The analysis in `bugfix.md` is based on reading the code. The exploration test confirms it by computation.

1. **Label depth (Bug 1).** `labelDrop` in `componentInstance` moves the label centre back toward the face by `LABEL_FACE_OFFSET − COMPONENT_FACE_OFFSET` = −4 mm, so the label ends up 1 mm off the face. This contradicts the header of `equipment-instances.ts`, which states that the plate and indicators stay closer to the face than the Components. `TextQuads` uses `depthTest: true`, `depthWrite: false`, and no polygon offset, while the plate material has a polygon offset of −1 (`withPolygonOffset`). The opaque plate is drawn first and wins the depth test. The likely intent was to keep the label behind the marker body, but it put the label behind the plate as well.
2. **Grid that ignores the furniture (Bug 2).** `cellPoint` and `markerSize` use `face.width × COMPONENT_GRID_WIDTH_SHARE` centred on the face, and `pickComponent` (`src/navigation/pick.ts`) inverts the same formula. The furniture positions are local expressions inside `faceInstances` (`ledU`, `iconU`, `afterIcons`, the band and text positions, `u = w/2 − EDGE_MARGIN − size/2` for the Power_Indicator, `w × LABEL_CENTRE_SHARE` for the label). Nothing exports them, so the geometry layer cannot see them, and `geometry/` may not import `render-model/` (today no `geometry/` file imports from `render-model/`, `renderer/`, `extensions/`, `overlays/`, or `panels/`).
3. **Text widths known only to the atlas.** The marker text and the face label have widths that only the glyph atlas knows, and the face label exists only for plain units and appearances that declare one. Both depend on the appearance registry, which the geometry readers do not receive.
4. **Labels without a width limit.** A label is one line at 9 mm em with no bound, so even with the area fixed, a long label would run over its neighbours and the furniture.

## Correctness Properties

Property 1: Bug Condition - Component labels show in front of the plate

_For any_ displayed state, geometry, declarations, appearance registry, glyph atlas layout, and Component that `visibleComponents` draws for some camera, where the Component's label text (`componentLabelText`) is non-empty, the fixed `componentInstance` SHALL give a label whose text equals that composed text, whose frame stands `LABEL_FACE_OFFSET` (4 mm) off the face along its normal, strictly more than `PLATE_OFFSET`, `INDICATOR_OFFSET`, and `TEXT_OFFSET` and at most `COMPONENT_FACE_OFFSET`, whose em height is `COMPONENT_LABEL_HEIGHT` (9 mm), and whose laid-out quads (`layoutText` with its `bounds`) are drawn at scale `k ≤ 1` with `k = 1` whenever the unscaled quads fit the label box; and the Component layer's text material SHALL have a polygon offset greater than `PLATE_POLYGON_OFFSET` and `INDICATOR_POLYGON_OFFSET`. For a plain marker the label begins with the Component_Kind's name, and for each field marked for display it holds "Label: value" or "Label: not reported".

**Validates: Requirements 2.1, 2.2, 2.3**

Property 2: Bug Condition - Component markers and labels stay clear of the face furniture

_For any_ displayed state, geometry placed with `faceFurnitureTable(declarations, registry, atlasTextMeasure(atlas))`, glyph atlas layout, and face of any Equipment item of any Equipment_Kind and height, including VM_Servers, Host_Servers, Switch_Equipment, and plain units with face labels, with any number of Components, the fixed code SHALL draw every Component marker footprint and every label footprint (quads after the fit) inside the face rectangle and at least `COMPONENT_CLEARANCE` (6 mm, less a 1e-9 m tolerance) from every furniture footprint that `equipmentInstance` gives for that face, including the VM_Marker's hatch band and the letters "VM". The marker and label of one Component SHALL lie inside that Component's grid cell, so the footprints of different Components do not overlap.

**Validates: Requirements 2.4, 2.5**

Property 3: Preservation - Equipment drawing, label text, and Component looks are unchanged

_For any_ generated hall, declarations, and registry, the fixed `buildEquipmentInstances` SHALL give instance data equal to that of the original (recorded on the unfixed code). The fixed `componentInstance` SHALL give the same `key`, `entityKey`, `kind`, `panelFace`, `right`, `up`, `normal`, `health`, `colour`, `icon`, `cue`, `appearance`, `shapeKey`, label text, and label colour as the original. Faces without Components, or with their View_Layer off, SHALL draw no marker and no label. The Status_LED Health_State SHALL equal the original's. No file under `packages/backend/` SHALL change.

**Validates: Requirements 3.4, 3.6, 3.8, 3.9, 3.10, 3.11**

Property 4: Preservation - Every position reader agrees with the drawn marker

_For any_ displayed state and geometry, with or without a face furniture table, and for every resolved Component: `componentPosition`, the marker centre of `componentInstance`, the position that `visibleComponents` tests against the draw distance, the first or last point of each `routeLink` route that ends at the Component, the Component outline centre of `highlight-instances.ts` (less its fixed standoff), and the tooltip anchor SHALL be the same point. A pointer ray that crosses the plane `COMPONENT_FACE_OFFSET` off the face inside a drawn Component's cell SHALL pick that Component. The cells SHALL follow code-unit key order in reading order whatever the arrival order. Each marker SHALL fit its cell with edge ≤ `MAX_MARKER_SIZE`, and no two markers of a face SHALL overlap. A face with one Component SHALL draw its marker wherever `faceShown` holds and the Component lies within the effective Component_Draw_Distance. Components beyond that distance SHALL have no marker and no label.

**Validates: Requirements 3.1, 3.2, 3.3, 3.5, 3.7**

## Fix Implementation

### Changes Required

#### 1. `src/geometry/face-layout.ts` (new, pure): the shared face layout

Imports only `./vec.js` and contract types, so `geometry/` still imports nothing from `render-model/` or `renderer/`.

1. **Constants moved here** from `equipment-instances.ts`, unchanged in value: `PLATE_OFFSET`, `INDICATOR_OFFSET`, `TEXT_OFFSET`, `PLATE_VERTICAL_GAP`, `PLATE_SIDE_INSET`, `INDICATOR_MAX_SIZE`, `INDICATOR_HEIGHT_SHARE`, `MARKER_BAND_WIDTH`, `MARKER_HEIGHT_SHARE`, `MARKER_TEXT_MAX_HEIGHT`, `LABEL_MAX_HEIGHT`, `TEXT_HEIGHT_SHARE`, `LABEL_CENTRE_SHARE`, `LABEL_FULL_SIZE_LENGTH`. `EDGE_MARGIN` and `INDICATOR_GAP` become exported. `equipment-instances.ts` re-exports the ones it exports today (`export { … } from "../geometry/face-layout.js"`), so no other import changes. `faceLabelHeight` moves here too and is re-exported.
2. **New constants**: `COMPONENT_CLEARANCE = INDICATOR_GAP` (0.006), `TEXT_ADVANCE_BOUND_EM = 1.0`, and `TEXT_INK_OVERHANG_EM = 0.1`. `COMPONENT_GRID_HEIGHT_SHARE` (0.8) moves here from `component-position.ts` and is re-exported there. `COMPONENT_GRID_WIDTH_SHARE` is removed, because the area replaces it.
3. **Types**: `FaceFurniture`, `TextMeasure`, `FaceLayout`, and `ComponentArea`, as in the Glossary. A `FaceFurniture` label is `{ kind: "text"; text: string }` or `{ kind: "field" }`. A field label is reserved at the width bound of `LABEL_FULL_SIZE_LENGTH` code points at the full em, because `faceLabelText` cuts the value and `faceLabelHeight` keeps a longer value at that width. `TextMeasure` is `{ extent(text, em, align): { left: number; right: number }; boundWidth(codePoints, em): number }`.
4. **`furniturePositions(width, height)`** returns `size`, `ledU`, `iconU`, `afterIcons`, `plateHeight`, `bandU`, `bandHeight`, `markerTextU`, `powerU`, `labelU`, and `textHeight(max)`, computed with exactly the expressions and operation order that `faceInstances` uses today, so the floats are bit-identical. `faceInstances` calls it in place of its local expressions.
5. **`faceLayout(size, furniture, measure)`** builds the reserved intervals. The Status_LED and icon are always reserved, as `[ledU − size/2, iconU + size/2]`. With a marker, the band and the text extent `measure.extent(text, textHeight(MARKER_TEXT_MAX_HEIGHT), "start")` from `markerTextU` are reserved. With the Power_Indicator, `[powerU − size/2, powerU + size/2]` is reserved; this also covers its "?" text, which is centred there at an em of at most 24 mm and is measured too. With a face label, its centred extent at `faceLabelHeight(text, textHeight(LABEL_MAX_HEIGHT))` from `labelU` is reserved. Each interval is widened by `COMPONENT_CLEARANCE`. The free intervals inside `[−w/2 + EDGE_MARGIN, w/2 − EDGE_MARGIN]` are what remains. The widest one becomes the area's u-range; ties go to the leftmost. Every reserved piece is treated as a full-height column, so one rule serves faces of every height, and the area stays one rectangle, which keeps `componentGrid`, `cellPoint`, and the pick inverse simple.
6. **Degenerate faces.** On a 0.6 m face the right free interval is positive whenever the face label extent is below 0.444 m (0.392 m on a VM_Server front). With `BOUND_TEXT_MEASURE`, the largest face label extent is (16 + 0.2) × 0.025 = 0.405 m, and only a VM_Server front has a Power_Indicator. Its plain label, "VM_Server", is 0.23 m with the bound. A free interval therefore exists for every face that the client draws, unless an atlas glyph is wider than 1.1 em. If no free interval is wider than 0, `faceLayout` falls back to the interval between the left furniture and the right limit, ignoring the face label, and sets `labelOverlap: true`. A unit test covers this case. It is the one case in which 2.5 cannot be met, and the Property 2 generators stay inside the bound.
7. **`DEFAULT_FACE_FURNITURE`**: a `FaceFurnitureTable` with `BOUND_TEXT_MEASURE` that knows the Equipment_Kind names only. VM_Server faces get the VM_Marker "VM", and the VM_Server front gets the Power_Indicator. Host_Server faces and the faces of other kinds get neither, and no kind gets a face label. This matches the production drawing of Host_Servers and VM_Servers with the Compute appearances. It is used where `placeHall` gets no table: unit tests, `bench/`, and `packages/backend/bench/`. For other kinds it does not know the appearance's furniture, which is why the Hall_Renderer always passes the real table.

#### 2. `src/render-model/face-furniture.ts` (new, pure): the table from declarations and appearances

1. **`faceContentOf(kindName, declarations, registry)`** is moved out of `equipmentInstance` with no change in behaviour. It resolves the appearance, the marker (the VM_Marker on every VM_Server, none on a Host_Server, otherwise the appearance's marker), the face label (the appearance's label or the plain unit's), the face style, the plate colour, and which faces show the Power_Indicator (the VM_Server front). `equipmentInstance` calls it, so the Equipment drawing and the table cannot drift apart.
2. **`faceFurnitureTable(declarations, registry, measure)`** maps each declared Equipment_Kind, and lazily any kind that no declaration names (drawn as the plain unit), to `{ front, rear }` `FaceFurniture`, using `faceContentOf` and the marker and label `faces` lists. It is memoized per (declarations, registry, measure) identity in a `WeakMap`, so one Data_Hall list gives one table object.

#### 3. `src/geometry/place-hall.ts` and `re-place-hall.ts`: carrying the table

1. `GeometryOptions` gains an optional `faceFurniture?: FaceFurnitureTable`. `resolveOptions` copies it only when it is given, so the geometry of callers that pass no table, including the explicit-width geometry digests of `low-equipment-baseline.json`, is unchanged. `EquipmentGeometry` gets no new field.
2. `rePlaceHall` compares `options.faceFurniture` by identity, not with `sameData`. A `Map` has no own keys, so `sameData` would call two different tables equal. A different table sets `frameMoved`.

#### 4. `src/geometry/component-position.ts`: one source for the Component grid

1. **`componentArea(geometry, equipment, face)`** returns the `ComponentArea` of the face from `faceLayout(face size, (geometry.options.faceFurniture ?? DEFAULT_FACE_FURNITURE).of(equipment.equipmentKind, face), table.measure)`. It is memoized per table, kind, face, width, and height, because only a few face sizes exist. Every reader below calls it.
2. **`cellPoint(area, cell, offset)`**: `u = u0 + (column + 0.5) / columns × (u1 − u0)` and `v = v1 − (row + 0.5) / rows × (v1 − v0)`, then into world coordinates through `area.face`. **`cellRect(area, cell)`** returns the cell's face-local rectangle. **`cellAt(area, columns, rows, u, v)`** is the inverse, with today's edge rule (`cellIndex`: an edge between cells belongs to the earlier cell).
3. `cellOnFace` and `componentPosition` use `componentGrid(count, u1 − u0, v1 − v0)`. `componentFace` and `faceComponents` are unchanged. The header is updated: the grid fills the Component area, not 90% of the face.

#### 5. The position readers

- `render-model/component-instances.ts`: `markerSize(area, cell)` uses the area's width and height divided by the columns and rows, with the same shares and maximum. `componentInstance` reads `componentArea` once. It drops `COMPONENT_GRID_WIDTH_SHARE` and `COMPONENT_GRID_HEIGHT_SHARE`.
- `render-model/draw-set.ts`, `visibleComponents`: reads `componentArea` per face and calls `cellPoint(area, …)`. `faceShown` is unchanged.
- `navigation/pick.ts`, `pickComponent`: intersects the ray with the face's plane at `COMPONENT_FACE_OFFSET`, converts the hit to face-local (u, v), and calls `cellAt(componentArea(...), …)`. It needs the `EquipmentGeometry` that its callers already hold. The doc comment is updated, and the `COMPONENT_GRID_*` imports are dropped.
- `render-model/highlight-instances.ts`, the Component outline: `cellPoint(area, cell)` and `markerSize(area, cell)`. `componentScale` is unchanged.
- `geometry/link-route.ts`, `input/input-controller.ts` (tooltip anchor), and the Go_To and focus paths call `componentPosition` and need no change.

#### 6. Component labels (Bug 1 and long labels)

**File**: `src/render-model/component-instances.ts`, `componentInstance`.

1. **Offset**: `LABEL_FACE_OFFSET = 0.004`. The frame centre is `cellPoint(area, cell, LABEL_FACE_OFFSET) − up × labelDrop`, built directly at 4 mm instead of moving back from the Component position. The doc comment states the order `PLATE_OFFSET (1.5) < INDICATOR_OFFSET (3) < TEXT_OFFSET (3.5) < LABEL_FACE_OFFSET (4) ≤ COMPONENT_FACE_OFFSET (5)`, and a unit test checks it.
2. **Label box**: in face-local v, from the marker's bottom edge (`vc − size/2`) down to the cell's bottom (`vc − cellH/2`). In u, the cell inset by `LABEL_SIDE_GAP = 0.001` on each side. The anchor stays at `vc − (size/2 + LABEL_GAP + COMPONENT_LABEL_HEIGHT/2)` when the box is at least `LABEL_GAP + COMPONENT_LABEL_HEIGHT` tall, and is otherwise moved to the box's vertical centre. `label.bounds` holds the box's left, right, bottom, and top relative to the anchor. On a 1U VM_Server face with one row, the box is 12 mm tall (−8 to −20 mm) and the anchor sits at −13.5 mm, 5.5 mm below its top.
3. **The fit, in `renderer/glyph-layout.ts`** (pure). `TextLabel` gains `bounds?: { left: number; right: number; bottom: number; top: number }`. `layoutText(atlas, text, height, align, bounds?)` lays the text out at `height`, takes the extents of its quads, and scales every quad about the label origin by `k = min(1, right / maxX, −left / −minX, top / maxY, −bottom / −minY)`, ignoring sides where the quads do not reach. The text therefore lies inside the bounds, at full size when it fits. `labelInstances` passes `label.bounds`. Face texts carry no `bounds`, so their layout is unchanged. The quad extent, including the SDF buffer, bounds every drawn pixel, because the fragment shader discards everything outside the quads.
4. **The text** (`componentLabelText`) and the colour are unchanged.

**File**: `src/renderer/glyph-atlas.ts`. `TextQuads` gains an optional constructor option `polygonOffset?: number`, applied as the plate's is (factor and units `−offset`). Without the option, the material is unchanged.

**File**: `src/renderer/component-layer.ts`. Its `TextQuads` is created with `COMPONENT_LABEL_POLYGON_OFFSET = 3`, above the plate's 1 and the indicators' 2, so the label stays in front of the plate at oblique views as well. In the face plane, the labels no longer share a footprint with any indicator or with their own marker, so the offset only decides against the plate.

**Why 4 mm.** In front of the plate, which fixes Bug 1. In front of the face text at 3.5 mm, which is not needed now that the footprints are apart, but keeps the header's rule that face furniture stays closer to the face than any part of a Component. Behind the Component position at 5 mm, where a marker's body spans 2 to 8 mm.

#### 7. The Hall_Renderer passes the real table

- `src/renderer/glyph-layout.ts`: `atlasTextMeasure(layout)` returns a `TextMeasure` whose `extent` is the quad extent of `layoutText` and whose `boundWidth(n, em)` is `n × maxAdvanceEm × em + 2 × overhang`, with `maxAdvanceEm` and the overhang taken from the atlas metrics. It is memoized per layout.
- `src/renderer/hall-renderer.ts`, `HallSyncOptions` gains `faceFurniture?(declarations): FaceFurnitureTable`. `#load` and `#change` place the hall with `{ ...geometryOptions, faceFurniture: faceFurniture(store.declarations.peek()) }`. When the declarations signal changes while a Data_Hall is open, HallSync reloads that hall's geometry (`#load` with the same state), so positions never use an older table than the one the Component layer draws with. The Component layer already rebuilds every instance when `settings.declarations` changes (`sameContext`).
- `src/app/bootstrap-three.ts` exposes `textMeasure: atlasTextMeasure(renderer.glyphs.layout)` on the `HallRendererHandle`. `src/app/bootstrap.ts` passes `faceFurniture: (d) => faceFurnitureTable(d, registry, handle.textMeasure)` to `HallSync`. Without a renderer, `DEFAULT_FACE_FURNITURE` applies, and nothing draws Components then.

#### 8. Spec text

`.kiro/specs/hall-view/design.md` gets these changes, each marked "(bugfix `component-labels-and-marker-overlap`)":
- Design choice 15: labels at 4 mm, in front of the plate, inside the label box, at 9 mm em when they fit and shrunk uniformly otherwise. The spike's layout (`gh = min(…, (cw − icon − 0.008) / (maxChars × 0.5))` in `spikes/hall-renderer/rw-scene.js`) also shrank labels to their cells.
- Design choices 4 and 5 (geometry and draw set): Components fill the Component area of `face-layout.ts`, not 90% of the face.
- Design choice 14: the VM_Marker and the other face furniture are reserved from the Component area.

### Decisions settled here

- **Long labels are shrunk to fit their cell, never cut and never overlapping (decision to confirm).** Cutting would drop field labels or values that 2.3 asks for. Overlapping neighbours at 9 mm keeps 2.1's em literally but makes the text unreadable even up close, and a label wider than the Component area would still break 2.5. Shrinking to the cell keeps 2.3 and 2.5. It reads 2.1's 9 mm as the full size, as generic-resources design choice 12 does for face labels (`LABEL_FULL_SIZE_LENGTH`) and as the spike did. Typical results: a Network_Port label (38 code points) is drawn at about 9 mm with 2 ports on a Host_Server face, about 6 mm with 4, and about 3 mm with 8. A Virtual_Interface label with one IP address (about 51 code points) is drawn at about 6.5 mm with 2 interfaces on a VM_Server face. Design choice 15 already makes the tooltip and the Interactive_Mode panel the readable source at a distance. Rejected alternative: two-line labels (one part per line). A 1U face (40 mm grid height) has room for one 9 mm line below a 16 mm marker, and wrapping only helps on taller faces.
- **The Component area is one rectangle: the widest free interval.** Rejected alternatives: using the space above and below the indicators on tall faces, and splitting the grid over two free intervals. Both complicate the grid order, the marker sizes, and the pick inverse, for faces that the Compute, Network, and Generic Extensions do not have with Components.
- **Text widths from the atlas, with a bound only where no atlas exists.** The geometry readers get exact text extents through the table that the Hall_Renderer builds with the atlas it draws with. `BOUND_TEXT_MEASURE` (1.0 em per code point plus 0.1 em overhang) is conservative and serves tests and benches only.
- **Layering.** `geometry/face-layout.ts` holds the constants, the types, and the layout arithmetic. `render-model/face-furniture.ts` holds the appearance resolution. The renderer supplies the measure. The import directions stay as they are: `render-model` → `geometry`, `renderer` → `geometry`, and `geometry` → `vec` and contract only.

### Risks and known limits

- **Parallax.** A marker body reaches 8 mm off the face, and a Component outline (`componentScale` up to 2.3) more. Seen at an oblique angle, the front of a marker can appear over furniture beside it, as a real port would. The requirements and the properties are about footprints in the face plane. The 6 mm clearance keeps the footprints apart.
- **Highlight outlines** (`highlight-instances.ts`) are out of scope and unchanged. An outline of 2.3 × a 16 mm marker extends about 10 mm beyond the marker, which can reach into the clearance on a dense face.
- **The low-equipment baseline.** `test/low-equipment-visible.preservation.property.test.ts` digests `visibleComponents` and `visibleLinks` in its level-camera cases. Both depend on Component positions, which this fix moves on purpose. The implementer first splits that test's level-camera digest into the Component-dependent outputs (`visibleComponents`, `visibleLinks`) and the rest, and records the split baseline on the current code (the low-equipment fix is complete, so its preservation now serves as a regression check). After this fix, only the Component-dependent digests are recorded again, and the rest must still match.
- **Tests with concrete coordinates.** Tests that assert concrete Component coordinates or grid shares (for example `component-instances.test.ts`, `link-route.test.ts`, `pick.test.ts`, and `draw-set.test.ts`) are updated to the area. Tests that compare readers with `componentPosition` keep passing.
- **Performance.** `visibleComponents` adds one memoized `componentArea` lookup per drawn face. The label fit runs once per label, when `labelInstances` builds the arrays. Neither depends on the frame rate.

## Testing Strategy

### Validation Approach

Every check is a computation on pure modules: instance data, face-local footprints, and `layoutText` quads on a test atlas. No GPU is needed. The exploration tests run first on the unfixed code and fail with the counterexamples below. The preservation tests record on the unfixed code and pass on it. Then the fix is applied and both sets run again. An optional manual check follows.

### Exploratory Bug Condition Checking

**Goal**: Show both defects on the unfixed code and confirm the root causes: the label offset is behind the plate, and the cells ignore the furniture.

**Test Plan**: Write `packages/client/test/component-labels-and-markers.property.test.ts`, with a header that names the bugfix `component-labels-and-marker-overlap` and Properties 1 and 2. Add support, extending existing files where they fit:
- `test/support/glyph-atlas.ts` (new): `fixedAtlasLayout()`, built with `assembleAtlas` from synthetic `SdfGlyph`s for `ATLAS_CHARSET` with deterministic advances from 0.3 to 1.0 em and realistic tops and bottoms. `test/support/arb/glyphs.ts` (new): `arbAtlasLayout()`, with random advances and heights within the same ranges.
- `test/support/face-footprints.ts` (new): the oracle. It computes `quadFootprint(matrix)`, `textFootprint(label, atlas)` (the union of `layoutText` quads, with `bounds` when present), `markerFootprint(instance)`, `furnitureFootprints(eqFace, atlas)`, and `offsetAlongNormal`. It reads only the instance data, never `face-layout.ts`, so it checks the fix independently.
- `test/support/arb/declarations.ts`: add `arbClientParts(declarations)`. It registers, for a random subset of the declared appearance ids, Equipment appearances with or without a face marker (1 to 4 code points) and a face label (static text of 1 to 24 code points, or a field label), and Component appearances with or without a state cue. `buildAppearanceRegistry` turns them into a registry. Kinds left out are drawn as plain units and plain markers.
- `test/support/fixed-hall.ts`: the measured cases as fixed examples: one VM_Rack of 40 Rack_Slots whose VM_Server holds 1 to 4 Virtual_Interfaces on the rear; one Host_Rack of 20 Rack_Slots whose Host_Server holds 8 Network_Ports; and a Switch_Equipment drawn as a plain unit with 3 ports.

On the unfixed code the test builds instances with today's API. After the fix it places the geometry with `faceFurnitureTable(declarations, registry, atlasTextMeasure(atlas))`, built from the same declarations, registry, and atlas that the oracle uses. A helper `placeWithTable` hides the difference, so it is the one place that changes between the two runs.

**Test Cases**:
1. **Label behind the plate**: for each fixed example, `offsetAlongNormal(label.frame.center) > PLATE_OFFSET` (will fail on unfixed code: 0.001 ≤ 0.0015).
2. **Plain marker name hidden**: a plain-marker Component's label begins with its kind name and stands in front of the plate (will fail on unfixed code by its offset).
3. **Two to four Virtual_Interfaces on a VM_Server rear**: no marker footprint overlaps the "VM" text or the band (will fail on unfixed code: left marker −0.143 to −0.127 over the text from −0.150).
4. **VM_Server front with the Power_Indicator**: with many Components, the rightmost marker stays clear of the Power_Indicator (may fail on unfixed code, depending on the count).
5. **Plain unit with a face label**: no marker or label footprint overlaps the face label (will fail on unfixed code).
6. **Generated halls (Property 2)**: `arbHallState()` with `arbPublicDeclarations()`, `arbClientParts`, and `arbAtlasLayout()`, at least 100 runs (will fail on unfixed code).

**Expected Counterexamples**:
- "label of `<key>` stands 0.0010 m off the face, behind the plate at 0.0015 m".
- "marker of `<key>` (−0.143 to −0.127) overlaps the marker text of `<entity>` (−0.150 to −0.11x)", and with three or four Components "… overlaps the marker band (−0.236 to −0.156)".
- Possible cause if a case fails for another reason: a furniture position that `faceInstances` computes differently from `furniturePositions`, which Property 3 would also catch.

### Fix Checking

**Goal**: For every input where the bug condition holds on the unfixed code, the fixed code gives Properties 1 and 2.

**Pseudocode:**
```
FOR ALL X = (state, declarations, registry, atlas, key) WHERE isBugCondition_original(X) DO
  table    ← faceFurnitureTable(declarations, registry, atlasTextMeasure(atlas))
  geometry ← placeHall(state.layout, { faceFurniture: table })
  inst     ← componentInstance_fixed(state, geometry, key, { declarations, registry })
  eqFace   ← face of equipmentInstance(..., inst.entityKey) named by inst.panelFace
  // Property 1
  IF componentLabelText(...) ≠ "" THEN
    ASSERT inst.label.text = componentLabelText(...)
    ASSERT PLATE_OFFSET < INDICATOR_OFFSET < TEXT_OFFSET
           < offsetAlongNormal(inst.label.frame.center, face) ≤ COMPONENT_FACE_OFFSET
    ASSERT inst.label.height = 0.009
    k ← fitScale(layoutText(atlas, inst.label.text, 0.009, "center", inst.label.bounds))
    ASSERT k ≤ 1 AND (unscaledQuadsFit(inst.label) ⇒ k = 1)
  // Property 2
  M ← markerFootprint(inst); L ← textFootprint(inst.label, atlas)
  ASSERT M ⊆ faceRect AND L ⊆ faceRect
  FOR EACH f IN furnitureFootprints(eqFace, atlas) DO
    ASSERT gap(M, f) ≥ COMPONENT_CLEARANCE − 1e-9 AND gap(L, f) ≥ COMPONENT_CLEARANCE − 1e-9
  ASSERT M ⊆ cellRect(inst) AND L ⊆ cellRect(inst)
END FOR
ASSERT componentLayerTextMaterial.polygonOffsetFactor < −INDICATOR_POLYGON_OFFSET   // offset 3
```

### Preservation Checking

**Goal**: For every input where the bug condition does not hold, and for every part of the drawing that the fix does not target, the fixed code gives the original's result.

**Pseudocode:**
```
FOR ALL (hall, declarations, registry) DO
  ASSERT digest(buildEquipmentInstances_fixed(input)) = recorded digest     // 3.4, 3.9
  FOR EACH resolved Component key DO
    ASSERT looks(componentInstance_fixed) = recorded looks(componentInstance_original)
           // key, entityKey, kind, panelFace, right, up, normal, health, colour, icon,
           // cue, appearance, shapeKey, label text, label colour   (3.8, 3.10)
END FOR

FOR ALL (state, geometry with or without a table, camera, settings, ray) DO   // 3.1–3.3, 3.5, 3.7
  FOR EACH resolved Component c DO
    p ← componentPosition(geometry, state, c)
    ASSERT componentInstance(c).center = p
    ASSERT position tested by visibleComponents for c = p
    ASSERT every routeLink ending at c starts or ends at p
    ASSERT componentOutlineCenter(c) = p + normal × (MARKER_DEPTH / 2 + COMPONENT_OUTLINE_STANDOFF)
    ASSERT tooltip anchor of c = p
  ASSERT pick(ray hitting c's cell on a drawn face) = c
  ASSERT cell order = code-unit key order, in reading order, for any arrival order
  ASSERT markers fit their cells, edge ≤ MAX_MARKER_SIZE, pairwise disjoint
  ASSERT visibleComponents(...) = reference model (hall-view Property 18) on the new positions
END FOR
ASSERT git diff --stat packages/backend = ∅                                  // 3.11
```

**Testing Approach**: Property-based testing with fast-check, at least 100 runs per property, observing the outputs on the unfixed code first. A recorded baseline covers what must stay identical, and the reader agreement properties need no baseline, because they compare readers with each other.

**Test Plan**: Write `packages/client/test/component-labels-and-markers.preservation.property.test.ts`. Run with `RACKWALK_RECORD_BASELINE=1` on the unfixed code, it writes `packages/client/test/support/component-labels-baseline.json`, which holds one SHA-256 digest of the canonical JSON (the `canonical` and `digestOf` helpers of the low-equipment test, moved to `test/support/digest.ts`) per case. The cases come from a fixed seed over `arbHallState()`, `arbPublicDeclarations()`, and `arbClientParts`. Every other run compares with that file, and a missing file fails the test. The Component looks leave out `center`, `size`, `label.frame`, `label.bounds`, and `label.height`, which this fix changes on purpose.

**Test Cases**:
1. **Equipment instances**: `buildEquipmentInstances` digests equal the recorded ones, which shows that moving the constants into `face-layout.ts` and the calls into `furniturePositions` kept every float.
2. **Component looks and label text**: equal to the recorded ones.
3. **No Components, or View_Layer off**: no marker and no label instance on such faces, and the face's Equipment instance equals the recorded one.
4. **Reader agreement**: the six readers give one point per Component, with and without a table.
5. **Picking**: a ray aimed at a point drawn uniformly inside a drawn Component's cell (less 1e-6 m from its edges) picks that Component. A ray inside the face but outside the area picks no Component and falls through to the Equipment pick, as a ray outside the grid does today.
6. **Order and fit**: shuffled arrival orders give the same cells, markers fit, and no two overlap.
7. **Draw distance and single Component**: `visibleComponents` equals the reference model of `test/support/arb/geometry.ts` on the new positions, and a face with one Component draws it wherever `faceShown` holds within the draw distance.
8. **Backend**: no file under `packages/backend/src/` changes, and the backend tests pass unchanged.

### Unit Tests

- `src/geometry/face-layout.test.ts`: `furniturePositions` gives the bugfix's measured values (LED −0.288 to −0.268, icon −0.262 to −0.242, band −0.236 to −0.156, marker text from −0.150, Power_Indicator 0.268 to 0.288). The Component area with `DEFAULT_FACE_FURNITURE` is −0.081 to 0.288 on a VM_Server rear, −0.081 to 0.262 on its front, and −0.236 to 0.288 on a Host_Server face, with v = ±0.4 h. A plain-unit label splits the free space and the wider part is taken, with ties going left. The fallback with `labelOverlap: true` applies when no free interval remains.
- `src/geometry/component-position.test.ts`: `cellPoint` and `cellAt` invert each other, including the edge rule, and `componentGrid` uses the area's aspect.
- `src/render-model/face-furniture.test.ts`: the VM_Marker on every VM_Server with or without an appearance, none on a Host_Server, the "SW" marker from `SWITCH_APPEARANCE`, plain-unit labels for missing appearances, field labels reserved at the 16-code-point bound, and the Power_Indicator on the VM_Server front only.
- `src/render-model/component-instances.test.ts`: `TEXT_OFFSET < LABEL_FACE_OFFSET ≤ COMPONENT_FACE_OFFSET`. The label anchor and bounds of the 1U case (anchor at −13.5 mm, box −8 to −20 mm) are checked, as is the anchor moved to the box centre in short cells.
- `src/renderer/glyph-layout.test.ts`: without `bounds`, the quads are bit-identical to today. With `bounds`, a text that fits is unscaled, and one that does not is scaled to touch the tightest side.
- `src/navigation/pick.test.ts`: the cases updated to the area, including one that aims at the old grid position over the "VM" text and now picks the VM_Server, not a Component.

### Property-Based Tests

- Property 1 and Property 2 over generated halls, declarations, client parts, and atlas layouts, with every Equipment_Kind and Rack_Slot count of the existing generators and 0 to 12 Components per face, at least 100 runs each.
- `src/renderer/glyph-layout.fit.property.test.ts`: for any atlas layout, text, em, alignment, and bounds, the scaled quads lie inside the bounds, `k ≤ 1`, and `k = 1` when the unscaled quads fit.
- `src/geometry/face-layout.area.property.test.ts`: for any face size (width 0.6 m, height from 2.0/48 to 2.0 m), `FaceFurniture`, and the bound measure, the area lies inside the face edge margins, keeps `COMPONENT_CLEARANCE` from every reserved interval, and has positive width.
- Property 3 and Property 4 as above, at least 100 runs each, beside the existing hall-view Properties 18 and 19 (`draw-set.components.property.test.ts`, `draw-set.links.property.test.ts`), which run unchanged on the new positions.

### Integration Tests

- `HallSync` with the real `EquipmentLayer` and `ComponentLayer` on a three.js `Scene` in Node, for the fixed VM_Server and Host_Server examples. The text `InstancedMesh` of the Component layer holds the glyphs of every label, its material has polygon offset 3, and the face text material has none. Reloading the declarations re-places the geometry with the new table.
- `test/hall-tooltip.integration.test.ts` and the pick integration cases still point at a Component's position and get that Component.
- **Optional manual visual check** (not part of the checkpoint): run `npm run dev --workspace=@rackwalk/client` in your own terminal against the Simulated_Adapter (`packages/backend/config/example.simulated.json`), walk the rear aisle of a VM_Rack and a Host_Rack, and check from about 0.5 to 1 m that each Virtual_Interface and Network_Port shows its label, that no marker covers the hatch band or the "VM" letters, and that no marker or label touches a Status_LED, an icon, or a Power_Indicator.
